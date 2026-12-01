#!/usr/bin/python3
"""Native GTK host for the bundled daemon; communicates only through pipes."""
import io
import json
import os
from pathlib import Path
import subprocess
import threading

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, GdkPixbuf, GLib, Gtk
import qrcode


def data_directory():
    root = os.environ.get("XDG_CONFIG_HOME", "")
    if not os.path.isabs(root):
        root = str(Path.home() / ".config")
    return Path(root) / "agentik"


def allocated_size(path):
    try:
        return path.stat().st_blocks * 512
    except OSError:
        return 0


class Window(Gtk.ApplicationWindow):
    def __init__(self, application=None, daemon=None, directory=None, autostart=True):
        super().__init__(application=application, title="Agentik")
        self.set_default_size(780, 850)
        self.set_border_width(18)
        self.process = None
        self.closing = False
        self.invitation = ""
        self.snapshot = None
        self.daemon = Path(daemon) if daemon else Path(__file__).resolve().with_name("agentik-daemon")
        self.directory = Path(directory) if directory else data_directory()
        self.connect("delete-event", self.close_requested)
        outer = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        self.add(outer)
        self.state = self.label("Stopped")
        outer.pack_start(self.state, False, False, 0)
        row = Gtk.Box(spacing=10)
        outer.pack_start(self.label("This computer"), False, False, 0)
        outer.pack_start(self.label("Name shown on your phone"), False, False, 0)
        self.name = Gtk.Entry(placeholder_text="Agentik")
        self.name.get_accessible().set_name("Name shown on your phone")
        self.saving_name = False
        row.pack_start(self.name, True, True, 0)
        row.pack_start(self.button("Save", self.save_name), False, False, 0)
        outer.pack_start(row, False, False, 0)
        self.name_feedback = self.label("Choose a name you will recognize in the phone app.")
        outer.pack_start(self.name_feedback, False, False, 0)
        top = Gtk.Box(spacing=16)
        self.qr = Gtk.Image()
        self.qr.set_size_request(240, 240)
        self.qr.get_accessible().set_name("Pairing QR code")
        top.pack_start(self.qr, False, False, 0)
        actions = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        actions.pack_start(self.label("Choose New QR code to pair a device, then scan it with Agentik.\nCheck the phone details below before approving."), False, False, 0)
        for title, action in [("New QR code", lambda: self.send("pair")), ("Copy invitation", self.copy_invitation), ("Show status", lambda: self.send("status"))]:
            actions.pack_start(self.button(title, action), False, False, 0)
        self.toggle = self.button("Start Agentik", self.toggle_running)
        actions.pack_start(self.toggle, False, False, 0)
        actions.pack_start(self.label("Closing this window stops Agentik."), False, False, 0)
        top.pack_start(actions, True, True, 0)
        outer.pack_start(top, False, False, 0)
        row = Gtk.Box(spacing=10)
        row.pack_start(self.label("Connected phones"), True, True, 0)
        row.pack_start(self.button("Disconnect all", self.disconnect_all), False, False, 0)
        row.pack_start(self.button("Reset access & new QR", self.reset_access), False, False, 0)
        outer.pack_start(row, False, False, 0)
        self.connections = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        phones = Gtk.ScrolledWindow()
        phones.set_min_content_height(65)
        phones.add(self.connections)
        outer.pack_start(phones, False, True, 0)
        self.show_connections([])
        self.log = Gtk.TextView(editable=False, cursor_visible=False, monospace=True)
        self.log.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        scroll = Gtk.ScrolledWindow()
        scroll.set_min_content_height(100)
        scroll.add(self.log)
        outer.pack_start(scroll, True, True, 0)
        outer.pack_start(self.label("History and database"), False, False, 0)
        path = self.label(str(self.directory / "agentik.db"))
        path.set_selectable(True)
        outer.pack_start(path, False, False, 0)
        self.size = self.label("")
        outer.pack_start(self.size, False, False, 0)
        row = Gtk.Box(spacing=10)
        row.pack_start(self.button("Clear all data", lambda: self.maintain(False)), False, False, 0)
        row.pack_start(self.button("Rebuild database", lambda: self.maintain(True)), False, False, 0)
        outer.pack_start(row, False, False, 0)
        self.timer = GLib.timeout_add_seconds(5, self.refresh)
        self.connect("destroy", lambda _: GLib.source_remove(self.timer))
        self.refresh()
        self.show_all()
        if autostart:
            self.start()

    @staticmethod
    def label(text):
        label = Gtk.Label(label=text, xalign=0)
        label.set_line_wrap(True)
        return label

    @staticmethod
    def button(title, action):
        button = Gtk.Button(label=title)
        button.connect("clicked", lambda _: action())
        return button

    def append(self, text):
        buffer = self.log.get_buffer()
        buffer.insert(buffer.get_end_iter(), text)
        if buffer.get_char_count() > 100000:
            buffer.delete(buffer.get_start_iter(), buffer.get_iter_at_offset(50000))
        self.log.scroll_to_iter(buffer.get_end_iter(), 0, False, 0, 0)
        if "History maintenance" in text:
            self.update_size()

    def consume(self, line):
        try:
            if line.startswith("AGENTIK_PAIRING:"):
                info = json.loads(line[len("AGENTIK_PAIRING:"):])
                GLib.idle_add(self.show_pairing, info)
            elif line.startswith("AGENTIK_NAME:"):
                name = json.loads(line[len("AGENTIK_NAME:"):])
                if isinstance(name, str):
                    self.name.set_text(name)
                    if self.saving_name:
                        self.name_feedback.set_text(f"Saved. Your phone will show “{name}”.")
                        self.saving_name = False
            elif line.startswith("Name was not saved:"):
                self.saving_name = False
                self.name_feedback.set_text(line.strip())
            elif line.startswith("AGENTIK_CONNECTIONS:"):
                self.show_connections(json.loads(line[len("AGENTIK_CONNECTIONS:"):]))
            elif line.startswith("AGENTIK1:"):
                self.invitation = line.strip()
                encoded = io.BytesIO()
                qrcode.make(self.invitation, border=4).save(encoded, format="PNG")
                loader = GdkPixbuf.PixbufLoader.new_with_type("png")
                loader.write(encoded.getvalue())
                loader.close()
                image = loader.get_pixbuf()
                self.qr.set_from_pixbuf(image.scale_simple(240, 240, GdkPixbuf.InterpType.NEAREST))
                self.append("QR code updated. Scan it on your phone.\n")
            elif not any(mark in line for mark in ["\x1b[", "█", "▀", "▄", "Or paste this text in the Mini App:"]):
                self.append(line)
        except (ValueError, TypeError, KeyError, GLib.Error):
            self.append("Could not read a desktop status update.\n")
        return False

    def start(self):
        if self.process is not None:
            return
        self.invitation = ""
        self.qr.clear()
        env = os.environ.copy()
        env["PATH"] = str(Path.home() / ".local/bin") + ":/usr/local/bin:" + env.get("PATH", "/usr/bin:/bin")
        try:
            child = subprocess.Popen([str(self.daemon), "-data-dir", str(self.directory)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=Path.home(), env=env, text=True, encoding="utf-8", errors="replace", bufsize=1)
        except OSError as error:
            self.state.set_text("Could not start Agentik")
            self.append(str(error) + "\n")
            return
        self.process = child
        self.state.set_text("Running — keep this window open to connect")
        self.toggle.set_label("Stop Agentik")
        self.send("connections")
        self.send("get-name")

        def read_output():
            for line in child.stdout:
                GLib.idle_add(self.consume, line)
            code = child.wait()
            child.stdout.close()
            child.stdin.close()
            GLib.idle_add(self.finished, child, code)
        threading.Thread(target=read_output, daemon=True).start()

    def finished(self, child, code):
        if self.process is not child:
            return False
        self.process = None
        self.invitation = ""
        self.qr.clear()
        self.show_connections([])
        self.state.set_text("Stopped" if code == 0 else "Stopped — see the details below")
        self.toggle.set_label("Start Agentik")
        self.toggle.set_sensitive(True)
        self.update_size()
        self.append(f"Agentik stopped (exit {code}).\n")
        if self.closing:
            self.destroy()
        return False

    def send(self, command):
        if self.process is None or self.process.poll() is not None:
            return
        # One local command per line, never interpreted by a shell.
        if "\n" in command or "\r" in command:
            return
        try:
            self.process.stdin.write(command + "\n")
            self.process.stdin.flush()
        except (OSError, ValueError):
            self.append("Could not send command to Agentik.\n")

    def show_pairing(self, info):
        if not isinstance(info, dict) or not isinstance(info.get("id"), str):
            return False
        details = "\n".join([
            "Phone: " + (info.get("name") or "Name not provided"),
            "Telegram ID: " + str(info.get("telegram_user_id") or "Not available"),
            "Username: " + (info.get("telegram_username") or "Not available"),
            "Key fingerprint: " + str(info.get("fingerprint", "")),
            "Requested: " + str(info.get("requested_at", "")),
            "Expires: " + str(info.get("expires_at", "")),
            "", "Compare the fingerprint with your phone. Allowing grants access to agents, files and a terminal on this computer."])
        dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.QUESTION, text="Allow this phone to connect?")
        dialog.format_secondary_text(details)
        dialog.add_button("Reject", Gtk.ResponseType.CANCEL)
        dialog.add_button("Allow", Gtk.ResponseType.OK)
        dialog.set_default_response(Gtk.ResponseType.CANCEL)
        self.present()
        allowed = dialog.run() == Gtk.ResponseType.OK
        dialog.destroy()
        self.send("pair-decision " + json.dumps({"id": info["id"], "allow": allowed}))
        if allowed:
            self.invitation = ""
            self.qr.clear()
        self.send("connections")
        return False

    def save_name(self):
        if self.process is None:
            self.name_feedback.set_text("Start Agentik to save the name.")
            return
        self.saving_name = True
        self.name_feedback.set_text("Saving…")
        self.send("set-name " + json.dumps(self.name.get_text()))

    def copy_invitation(self):
        if self.invitation and self.confirm("Copy pairing invitation?", "Clipboard managers may retain it. Paste only into Agentik. The clipboard will be cleared after 30 seconds if unchanged."):
            clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
            copied = self.invitation
            clipboard.set_text(copied, -1)
            def clear_if_unchanged():
                def received(_clipboard, text, _data):
                    if text == copied:
                        clipboard.clear()
                clipboard.request_text(received, None)
                return False
            GLib.timeout_add_seconds(30, clear_if_unchanged)

    def show_connections(self, phones):
        if not isinstance(phones, list) or not all(isinstance(p, dict) and all(isinstance(p.get(k), str) for k in ("id", "label", "status")) for p in phones):
            return
        if phones == self.snapshot:
            return
        self.snapshot = phones
        for child in self.connections.get_children():
            child.destroy()
        if not phones:
            self.connections.pack_start(self.label("No phones connected"), False, False, 0)
        for phone in phones:
            row = Gtk.Box(spacing=10)
            row.pack_start(self.label(phone["label"] + " · " + phone["status"]), True, True, 0)
            if isinstance(phone.get("client_id"), int) and phone["client_id"] > 0:
                row.pack_start(self.button("Rename", lambda identifier=phone["client_id"], name=phone["label"]: self.rename_phone(identifier, name)), False, False, 0)
            row.pack_start(self.button("Details", lambda details=phone: self.phone_details(details)), False, False, 0)
            row.pack_start(self.button("Disconnect", lambda identifier=phone["id"]: self.disconnect(identifier)), False, False, 0)
            self.connections.pack_start(row, False, False, 0)
        self.connections.show_all()

    def phone_details(self, phone):
        details = "\n".join(label + ": " + str(phone.get(key) or "Not available") for key, label in [("label", "Phone"), ("status", "Status"), ("paired_at", "Paired"), ("connected_at", "Connection started"), ("telegram_user_id", "Telegram ID"), ("fingerprint", "Key fingerprint")])
        dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.INFO, text="Phone details", buttons=Gtk.ButtonsType.CLOSE)
        dialog.format_secondary_text(details + "\n\nHardware model, phone number and battery level are not available.")
        dialog.run()
        dialog.destroy()

    def rename_phone(self, identifier, name):
        dialog = Gtk.Dialog(title="Phone name", transient_for=self, modal=True)
        dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
        dialog.add_button("Save", Gtk.ResponseType.OK)
        entry = Gtk.Entry(text=name, max_length=64, activates_default=True)
        dialog.set_default_response(Gtk.ResponseType.OK)
        content = dialog.get_content_area()
        content.set_border_width(16)
        content.set_spacing(12)
        content.pack_start(self.label("Shown on this computer. Renaming keeps the phone connected."), False, False, 0)
        content.pack_start(entry, False, False, 0)
        dialog.show_all()
        entry.grab_focus()
        entry.select_region(0, -1)
        response = dialog.run()
        value = entry.get_text().strip()
        dialog.destroy()
        if response == Gtk.ResponseType.OK:
            self.send("rename-phone " + json.dumps({"client_id": identifier, "name": value}))
            self.send("connections")

    def disconnect(self, identifier):
        self.send("disconnect " + identifier)
        self.send("connections")

    def disconnect_all(self):
        self.send("disconnect-all")
        self.send("connections")

    def confirm(self, title, detail):
        dialog = Gtk.MessageDialog(transient_for=self, modal=True, message_type=Gtk.MessageType.WARNING, text=title)
        dialog.format_secondary_text(detail)
        dialog.add_button("Cancel", Gtk.ResponseType.CANCEL)
        dialog.add_button("Confirm", Gtk.ResponseType.OK)
        dialog.set_default_response(Gtk.ResponseType.CANCEL)
        response = dialog.run()
        dialog.destroy()
        return response == Gtk.ResponseType.OK

    def maintain(self, rebuild):
        if self.process is None:
            self.append("Start Agentik first.\n")
            return
        if self.confirm("Rebuild history database?" if rebuild else "Clear all data?", "All Agentik chats and saved folder entries will be deleted. Paired devices and files on disk are kept. This cannot run while an agent is responding."):
            self.send("rebuild-history" if rebuild else "clear-history")
            self.append("History maintenance requested in the background. Devices remain connected.\n")

    def reset_access(self):
        if self.process is not None and self.confirm("Reset access for every phone?", "All phones will be disconnected and old access and QR codes will stop working. Each phone must pair again. Chat history is kept."):
            self.send("reset-access")
            self.send("connections")

    def update_size(self):
        database, journal, shared = [allocated_size(self.directory / name) for name in ("agentik.db", "agentik.db-wal", "agentik.db-shm")]
        self.size.set_text(f"Database: {database / 1024:.1f} KiB · Working journal: {journal / 1024:.1f} KiB\nTotal on disk: {(database + journal + shared) / 1024:.1f} KiB. Includes device settings and SQLite shared memory.")

    def refresh(self):
        self.update_size()
        self.send("connections")
        return True

    def stop(self):
        if self.process is not None and self.process.poll() is None:
            self.state.set_text("Stopping…")
            self.toggle.set_sensitive(False)
            self.process.terminate()

    def toggle_running(self):
        self.start() if self.process is None else self.stop()

    def close_requested(self, *_):
        if self.process is None:
            return False
        self.closing = True
        self.stop()
        return True


class Application(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="com.agentik.desktop")

    def do_activate(self):
        window = self.get_active_window()
        if window is None:
            window = Window(self)
        window.present()


if __name__ == "__main__":
    GLib.set_application_name("Agentik")
    raise SystemExit(Application().run(None))
