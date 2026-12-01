"""Run with system Python under xvfb-run; all state and processes are disposable."""
import json
from pathlib import Path
import tempfile
import time
import unittest
from gi.repository import GLib, Gtk
from agentik import Window

FAKE = '''#!/usr/bin/python3
import json, signal, sys
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
print('AGENTIK1:desktop-test-invitation', flush=True)
for line in sys.stdin:
    command=line.strip()
    if command == 'get-name': print('AGENTIK_NAME:"Test computer"', flush=True)
    elif command == 'connections': print('AGENTIK_CONNECTIONS:[]', flush=True)
    else: print('Received: ' + command, flush=True)
'''


def wait_for(predicate):
    until = time.monotonic() + 5
    while time.monotonic() < until:
        while GLib.MainContext.default().pending():
            GLib.MainContext.default().iteration(False)
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError('Desktop condition timed out')


class DesktopTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name)
        daemon = self.path / 'fake-daemon'
        daemon.write_text(FAKE)
        daemon.chmod(0o755)
        self.window = Window(daemon=daemon, directory=self.path / 'state')
        wait_for(lambda: self.window.name.get_text() == 'Test computer')

    def tearDown(self):
        self.window.stop()
        wait_for(lambda: self.window.process is None)
        self.window.destroy()
        self.temp.cleanup()

    def text(self):
        buffer = self.window.log.get_buffer()
        return buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), True)

    def test_qr_and_restart_lifecycle(self):
        self.assertIsNotNone(self.window.qr.get_pixbuf())
        self.assertNotIn('AGENTIK1:', self.text())
        child = self.window.process
        self.window.stop()
        wait_for(lambda: self.window.process is None)
        self.assertIsNotNone(child.poll())
        self.assertEqual(self.window.invitation, '')
        self.window.start()
        wait_for(lambda: self.window.invitation != '')
        self.assertNotEqual(child.pid, self.window.process.pid)

    def test_close_waits_for_child_exit(self):
        child = self.window.process
        self.assertTrue(self.window.close_requested())
        wait_for(lambda: self.window.process is None)
        self.assertIsNotNone(child.poll())

    def test_commands_require_confirmation_and_names_stay_one_line(self):
        self.window.confirm = lambda *_: False
        self.window.maintain(False)
        self.window.reset_access()
        self.window.send('status')
        wait_for(lambda: 'Received: status' in self.text())
        self.assertNotIn('Received: clear-history', self.text())
        self.assertNotIn('Received: reset-access', self.text())
        self.window.confirm = lambda *_: True
        self.window.maintain(True)
        wait_for(lambda: 'Received: rebuild-history' in self.text())
        self.window.name.set_text('My "computer"')
        self.window.save_name()
        wait_for(lambda: 'Received: set-name ' in self.text())
        self.assertIn('set-name ' + json.dumps('My "computer"'), self.text())
        self.window.consume('AGENTIK_NAME:' + json.dumps('My "computer"'))
        self.assertIn('Saved.', self.window.name_feedback.get_text())
        self.window.consume('Name was not saved: test error')
        self.assertIn('test error', self.window.name_feedback.get_text())
        self.window.send('status\nreset-access')
        self.assertNotIn('Received: reset-access', self.text())

    def test_pairing_dialog_sends_decision_for_exact_request(self):
        sent = []
        self.window.send = sent.append
        for response, allowed in [(Gtk.ResponseType.OK, True), (Gtk.ResponseType.CANCEL, False)]:
            def answer():
                for dialog in Gtk.Window.list_toplevels():
                    if isinstance(dialog, Gtk.MessageDialog):
                        dialog.response(response)
                        return False
                return True
            GLib.idle_add(answer)
            self.window.show_pairing({"id": "request-specific", "name": "My phone", "fingerprint": "test-code"})
            payload = json.loads(sent[-2].removeprefix("pair-decision "))
            self.assertEqual(payload, {"id": "request-specific", "allow": allowed})

    def test_phone_rename_control_targets_stable_client(self):
        calls = []
        self.window.rename_phone = lambda identifier, name: calls.append((identifier, name))
        self.window.show_connections([{'id': 'connection-1', 'client_id': 7, 'label': 'My Pixel', 'status': 'Connected'}])
        row = self.window.connections.get_children()[0]
        row.get_children()[1].clicked()
        self.assertEqual(calls, [(7, 'My Pixel')])
        self.window.show_connections([{'id': 'connection-2', 'client_id': 7, 'label': 'Work phone', 'status': 'Connected'}])
        self.assertIn('Work phone', self.window.connections.get_children()[0].get_children()[0].get_text())

    def test_device_controls_and_database_path(self):
        self.window.show_connections([{'id':'test-connection', 'label':'Test phone', 'status':'connected'}])
        row = self.window.connections.get_children()[0]
        row.get_children()[-1].clicked()
        wait_for(lambda: 'Received: disconnect test-connection' in self.text())
        self.window.directory.mkdir()
        (self.window.directory / 'agentik.db').write_bytes(b'x' * 8192)
        self.window.update_size()
        self.assertIn('Database: 8.0 KiB', self.window.size.get_text())
        # Save a synthetic screenshot for human inspection, never a real QR/key.
        from gi.repository import Gdk
        self.window.show_connections([])
        wait_for(lambda: self.window.get_window() is not None)
        frames = []
        self.window.add_tick_callback(lambda *_: (frames.append(True) or len(frames) < 3))
        wait_for(lambda: len(frames) == 3)
        screenshot = Gdk.pixbuf_get_from_window(self.window.get_window(), 0, 0, self.window.get_allocated_width(), self.window.get_allocated_height())
        screenshot.savev('/tmp/agentik-linux-desktop.png', 'png', [], [])


if __name__ == '__main__':
    unittest.main()
