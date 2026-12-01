import AppKit
import CoreImage

// A native host for the bundled daemon. No shell, localhost server, or stored QR secrets.
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var window: NSWindow!
    private let output = NSTextView()
    private let qr = NSImageView()
    private let state = NSTextField(labelWithString: "Starting…")
    private let command = NSTextField()
    private let historySize = NSTextField(labelWithString: "")
    private var sizeTimer: Timer?
    private var toggle: NSButton!
    private var process: Process?
    private var input: Pipe?
    private var pipes: [Pipe] = []
    private var stdoutBuffer = Data()
    private var quitting = false
    private var invitation = ""
    private var historyDirectory: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Agentik", isDirectory: true)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit Agentik", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let item = NSMenuItem(); item.submenu = appMenu; menu.addItem(item)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let editItem = NSMenuItem(title: "Edit", action: nil, keyEquivalent: ""); editItem.submenu = edit; menu.addItem(editItem)
        NSApp.mainMenu = menu
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 760), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Agentik"
        window.minSize = NSSize(width: 720, height: 680)
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = NSStackView(); content.orientation = .vertical; content.alignment = .leading; content.spacing = 14
        content.edgeInsets = NSEdgeInsets(top: 24, left: 24, bottom: 24, right: 24)
        window.contentView = content
        let title = NSTextField(labelWithString: "Agentik"); title.font = .systemFont(ofSize: 28, weight: .bold)
        content.addArrangedSubview(title)
        content.addArrangedSubview(state)
        let top = NSStackView(); top.orientation = .horizontal; top.spacing = 24; top.alignment = .centerY
        qr.imageScaling = .scaleProportionallyUpOrDown
        qr.wantsLayer = true; qr.layer?.backgroundColor = NSColor.white.cgColor
        qr.setAccessibilityLabel("Pairing QR code")
        qr.widthAnchor.constraint(equalToConstant: 240).isActive = true
        qr.heightAnchor.constraint(equalToConstant: 240).isActive = true
        top.addArrangedSubview(qr)
        let actions = NSStackView(); actions.orientation = .vertical; actions.alignment = .leading; actions.spacing = 12
        let instructions = NSTextField(wrappingLabelWithString: "Scan the QR code in Agentik on your phone.\n\nCheck the phone details below, then type y and press Return to approve, or n to reject.")
        instructions.widthAnchor.constraint(equalToConstant: 400).isActive = true
        actions.addArrangedSubview(instructions)
        actions.addArrangedSubview(button("New QR code", #selector(newQR)))
        actions.addArrangedSubview(button("Copy invitation", #selector(copyInvitation)))
        actions.addArrangedSubview(button("Show status", #selector(status)))
        toggle = button("Stop Agentik", #selector(toggleRunning)); actions.addArrangedSubview(toggle)
        actions.addArrangedSubview(NSTextField(wrappingLabelWithString: "Closing this window stops Agentik and disconnects the phone."))
        top.addArrangedSubview(actions); content.addArrangedSubview(top)
        output.isEditable = false; output.isSelectable = true; output.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        output.textContainerInset = NSSize(width: 10, height: 10)
        output.isVerticallyResizable = true; output.isHorizontallyResizable = false
        output.autoresizingMask = [.width]; output.textContainer?.widthTracksTextView = true
        let scroll = NSScrollView(); scroll.hasVerticalScroller = true; scroll.borderType = .bezelBorder; scroll.documentView = output
        content.addArrangedSubview(scroll)
        scroll.widthAnchor.constraint(equalTo: content.widthAnchor, constant: -48).isActive = true
        scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 140).isActive = true
        let row = NSStackView(); row.orientation = .horizontal; row.spacing = 10
        command.placeholderString = "y / n to confirm a phone, or enter a command"
        command.target = self; command.action = #selector(sendCommand)
        row.addArrangedSubview(command); row.addArrangedSubview(button("Send", #selector(sendCommand)))
        content.addArrangedSubview(row); row.widthAnchor.constraint(equalTo: scroll.widthAnchor).isActive = true
        let historyTitle = NSTextField(labelWithString: "History and database")
        historyTitle.font = .systemFont(ofSize: 13, weight: .semibold)
        content.addArrangedSubview(historyTitle)
        let historyPath = NSTextField(wrappingLabelWithString: historyDirectory.appendingPathComponent("agentik.db").path)
        historyPath.isSelectable = true
        historyPath.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        content.addArrangedSubview(historyPath)
        content.addArrangedSubview(historySize)
        updateHistorySize()
        sizeTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.updateHistorySize() }
        historyPath.widthAnchor.constraint(equalTo: scroll.widthAnchor).isActive = true
        let historyActions = NSStackView(); historyActions.orientation = .horizontal; historyActions.spacing = 12
        historyActions.addArrangedSubview(button("Delete history", #selector(clearHistory)))
        historyActions.addArrangedSubview(button("Rebuild database", #selector(rebuildHistory)))
        content.addArrangedSubview(historyActions)
        window.center(); window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        start()
    }

    private func button(_ title: String, _ action: Selector) -> NSButton {
        let b = NSButton(title: title, target: self, action: action); b.bezelStyle = .rounded; return b
    }
    private func append(_ text: String) {
        output.textStorage?.append(NSAttributedString(string: text, attributes: [.font: NSFont.monospacedSystemFont(ofSize: 12, weight: .regular), .foregroundColor: NSColor.textColor]))
        if output.string.utf16.count > 100_000 { output.textStorage?.deleteCharacters(in: NSRange(location: 0, length: 50_000)) }
        output.scrollToEndOfDocument(nil)
    }
    private func start() {
        guard process == nil else { return }
        stdoutBuffer.removeAll(); invitation = ""; qr.image = nil
        let child = Process()
        child.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/agentik-daemon")
        child.arguments = ["-pair", "-data-dir", historyDirectory.path]
        // Finder's PATH excludes common CLI installs; do not execute shell startup files.
        var env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        env["PATH"] = [home + "/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"].joined(separator: ":")
        child.environment = env; child.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        let stdin = Pipe(); input = stdin; child.standardInput = stdin
        let stdout = Pipe(); let stderr = Pipe(); pipes = [stdout, stderr]
        child.standardOutput = stdout; child.standardError = stderr
        stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async { self?.consume(data) }
        }
        stderr.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async { self?.append(String(decoding: data, as: UTF8.self)) }
        }
        child.terminationHandler = { [weak self] child in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.pipes.forEach { $0.fileHandleForReading.readabilityHandler = nil }
                self.pipes = []; self.input = nil; self.process = nil
                self.qr.image = nil; self.invitation = ""
                self.state.stringValue = child.terminationStatus == 0 ? "Stopped" : "Stopped — see the details below"
                self.toggle.title = "Start Agentik"; self.toggle.isEnabled = true
                self.append("\nAgentik stopped (exit \(child.terminationStatus)).\n")
                if self.quitting { NSApp.reply(toApplicationShouldTerminate: true) }
            }
        }
        do {
            try child.run(); process = child
            state.stringValue = "Running — keep this window open to connect"; toggle.title = "Stop Agentik"
        } catch {
            pipes.forEach { $0.fileHandleForReading.readabilityHandler = nil }; pipes = []; input = nil
            state.stringValue = "Could not start Agentik"; toggle.title = "Start Agentik"
            append("\(error.localizedDescription)\n")
        }
    }
    private func consume(_ data: Data) {
        stdoutBuffer.append(data)
        while let newline = stdoutBuffer.firstIndex(of: 10) {
            let line = String(decoding: stdoutBuffer[..<newline], as: UTF8.self)
            stdoutBuffer.removeSubrange(...newline)
            if line.hasPrefix("AGENTIK1:") {
                invitation = line.trimmingCharacters(in: .whitespacesAndNewlines)
                let filter = CIFilter(name: "CIQRCodeGenerator")!
                filter.setValue(Data(invitation.utf8), forKey: "inputMessage")
                filter.setValue("M", forKey: "inputCorrectionLevel")
                if let code = filter.outputImage {
                    let padded = code.extent.insetBy(dx: -4, dy: -4)
                    let white = CIImage(color: CIColor.white).cropped(to: padded)
                    let image = code.composited(over: white).transformed(by: CGAffineTransform(scaleX: 4, y: 4))
                    if let cg = CIContext().createCGImage(image, from: image.extent) { qr.image = NSImage(cgImage: cg, size: NSSize(width: image.extent.width, height: image.extent.height)) }
                }
                append("QR code updated. Scan it on your phone.\n")
            } else if line.contains("\u{001B}[") || line.contains("█") || line.contains("▀") || line.contains("▄") || line == "Or paste this text in the Mini App:" {
                // The native QR above replaces the console's Unicode rendering.
            } else { append(line + "\n") }
        }
    }
    private func send(_ text: String) {
        guard process?.isRunning == true, let handle = input?.fileHandleForWriting else { return }
        do { try handle.write(contentsOf: Data((text + "\n").utf8)) }
        catch { append("Could not send command: \(error.localizedDescription)\n") }
    }
    @objc private func sendCommand() { let text = command.stringValue; command.stringValue = ""; send(text) }
    private func updateHistorySize() {
        var total: Int64 = 0
        for name in ["agentik.db", "agentik.db-wal", "agentik.db-shm"] {
            if let values = try? historyDirectory.appendingPathComponent(name).resourceValues(forKeys: [.totalFileAllocatedSizeKey, .fileAllocatedSizeKey, .fileSizeKey]), let bytes = values.totalFileAllocatedSize ?? values.fileAllocatedSize ?? values.fileSize {
                total += Int64(bytes)
            }
        }
        historySize.stringValue = "Disk usage (database and supporting files): " + ByteCountFormatter.string(fromByteCount: total, countStyle: .file)
    }
    private func confirmHistoryMaintenance(rebuild: Bool) {
        guard process?.isRunning == true else {
            let notice = NSAlert(); notice.messageText = "Start Agentik first"; notice.runModal(); return
        }
        let alert = NSAlert()
        alert.messageText = rebuild ? "Rebuild history database?" : "Delete all history?"
        alert.informativeText = "All Agentik chats will be permanently deleted. Paired devices and working folders will be kept. This operation cannot run while an agent is responding."
        alert.alertStyle = .warning
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: rebuild ? "Rebuild" : "Delete")
        if alert.runModal() == .alertSecondButtonReturn {
            append("\nThe operation is running in the background. Devices remain connected.\n")
            send(rebuild ? "rebuild-history" : "clear-history")
        }
    }
    @objc private func clearHistory() { confirmHistoryMaintenance(rebuild: false) }
    @objc private func rebuildHistory() { confirmHistoryMaintenance(rebuild: true) }
    @objc private func newQR() { send("pair") }
    @objc private func status() { send("status") }
    @objc private func copyInvitation() {
        guard !invitation.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(invitation, forType: .string)
    }
    @objc private func toggleRunning() { if process == nil { start() } else { stop() } }
    private func stop() {
        guard let child = process, child.isRunning else { return }
        state.stringValue = "Stopping…"; toggle.isEnabled = false
        child.terminate()
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { NSApp.terminate(nil); return false }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard process?.isRunning == true else { return .terminateNow }
        quitting = true; stop(); return .terminateLater
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil); return true
    }
}
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
