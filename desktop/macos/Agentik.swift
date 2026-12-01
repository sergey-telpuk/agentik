import AppKit
import CoreImage

// A native host for the bundled daemon. No shell, localhost server, or stored QR secrets.
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var window: NSWindow!
    private let output = NSTextView()
    private let qr = NSImageView()
    private let state = NSTextField(labelWithString: "Starting…")
    private let computerName = NSTextField()
    private let nameFeedback = NSTextField(labelWithString: "Choose a name you will recognize in the phone app.")
    private var savingName = false
    private let connections = NSStackView()
    private var connectionsSnapshot = ""
    private let historySize = NSTextField(wrappingLabelWithString: "")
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
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 900), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Agentik"
        window.minSize = NSSize(width: 720, height: 820)
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = NSStackView(); content.orientation = .vertical; content.alignment = .leading; content.spacing = 14
        content.edgeInsets = NSEdgeInsets(top: 24, left: 24, bottom: 24, right: 24)
        window.contentView = content
        let title = NSTextField(labelWithString: "Agentik"); title.font = .systemFont(ofSize: 28, weight: .bold)
        content.addArrangedSubview(title)
        content.addArrangedSubview(state)
        let nameRow = NSStackView(); nameRow.orientation = .horizontal; nameRow.spacing = 10
        let nameTitle = NSTextField(labelWithString: "This computer")
        nameTitle.font = .systemFont(ofSize: 13, weight: .semibold)
        content.addArrangedSubview(nameTitle)
        let nameDescription = NSTextField(labelWithString: "Name shown on your phone")
        nameDescription.textColor = .secondaryLabelColor
        content.addArrangedSubview(nameDescription)
        computerName.setAccessibilityLabel("Name shown on your phone")
        computerName.placeholderString = "Leave blank to use Agentik"
        nameRow.addArrangedSubview(computerName)
        nameRow.addArrangedSubview(button("Save", #selector(saveComputerName)))
        content.addArrangedSubview(nameRow)
        nameFeedback.font = .systemFont(ofSize: 11)
        nameFeedback.textColor = .secondaryLabelColor
        content.addArrangedSubview(nameFeedback)
        nameRow.widthAnchor.constraint(equalTo: content.widthAnchor, constant: -48).isActive = true
        let top = NSStackView(); top.orientation = .horizontal; top.spacing = 24; top.alignment = .centerY
        qr.imageScaling = .scaleProportionallyUpOrDown
        qr.wantsLayer = true; qr.layer?.backgroundColor = NSColor.white.cgColor
        qr.setAccessibilityLabel("Pairing QR code")
        qr.widthAnchor.constraint(equalToConstant: 240).isActive = true
        qr.heightAnchor.constraint(equalToConstant: 240).isActive = true
        top.addArrangedSubview(qr)
        let actions = NSStackView(); actions.orientation = .vertical; actions.alignment = .leading; actions.spacing = 12
        let instructions = NSTextField(wrappingLabelWithString: "Choose New QR code when you want to pair a device. Scan it in Agentik on your phone.\n\nA connection request will appear here. Review the phone details and choose Allow or Reject.")
        instructions.widthAnchor.constraint(equalToConstant: 400).isActive = true
        actions.addArrangedSubview(instructions)
        actions.addArrangedSubview(button("New QR code", #selector(newQR)))
        actions.addArrangedSubview(button("Copy invitation", #selector(copyInvitation)))
        actions.addArrangedSubview(button("Show status", #selector(status)))
        toggle = button("Stop Agentik", #selector(toggleRunning)); actions.addArrangedSubview(toggle)
        actions.addArrangedSubview(NSTextField(wrappingLabelWithString: "Closing this window stops Agentik and disconnects the phone."))
        top.addArrangedSubview(actions); content.addArrangedSubview(top)
        let phoneHeader = NSStackView(); phoneHeader.orientation = .horizontal; phoneHeader.spacing = 12
        let phoneTitle = NSTextField(labelWithString: "Connected phones"); phoneTitle.font = .systemFont(ofSize: 13, weight: .semibold)
        phoneHeader.addArrangedSubview(phoneTitle)
        phoneHeader.addArrangedSubview(button("Disconnect all", #selector(disconnectAll)))
        phoneHeader.addArrangedSubview(button("Reset access & new QR", #selector(resetAccess)))
        content.addArrangedSubview(phoneHeader)
        connections.orientation = .vertical; connections.alignment = .leading; connections.spacing = 6
        let phoneScroll = NSScrollView(); phoneScroll.hasVerticalScroller = true; phoneScroll.documentView = connections
        connections.translatesAutoresizingMaskIntoConstraints = false
        connections.widthAnchor.constraint(equalTo: phoneScroll.contentView.widthAnchor).isActive = true
        content.addArrangedSubview(phoneScroll)
        phoneScroll.heightAnchor.constraint(equalToConstant: 92).isActive = true
        phoneScroll.widthAnchor.constraint(equalTo: content.widthAnchor, constant: -48).isActive = true
        showConnections("[]")
        output.isEditable = false; output.isSelectable = true; output.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        output.textContainerInset = NSSize(width: 10, height: 10)
        output.isVerticallyResizable = true; output.isHorizontallyResizable = false
        output.autoresizingMask = [.width]; output.textContainer?.widthTracksTextView = true
        let scroll = NSScrollView(); scroll.hasVerticalScroller = true; scroll.borderType = .bezelBorder; scroll.documentView = output
        content.addArrangedSubview(scroll)
        scroll.widthAnchor.constraint(equalTo: content.widthAnchor, constant: -48).isActive = true
        scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 140).isActive = true
        let historyTitle = NSTextField(labelWithString: "History and database")
        historyTitle.font = .systemFont(ofSize: 13, weight: .semibold)
        content.addArrangedSubview(historyTitle)
        let historyPath = NSTextField(wrappingLabelWithString: historyDirectory.appendingPathComponent("agentik.db").path)
        historyPath.isSelectable = true
        historyPath.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        content.addArrangedSubview(historyPath)
        content.addArrangedSubview(historySize)
        historySize.widthAnchor.constraint(equalTo: scroll.widthAnchor).isActive = true
        updateHistorySize()
        let refreshTimer = Timer(timeInterval: 5, repeats: true) { [weak self] _ in self?.updateHistorySize(); self?.send("connections") }
        RunLoop.main.add(refreshTimer, forMode: .common)
        sizeTimer = refreshTimer
        historyPath.widthAnchor.constraint(equalTo: scroll.widthAnchor).isActive = true
        let historyActions = NSStackView(); historyActions.orientation = .horizontal; historyActions.spacing = 12
        historyActions.addArrangedSubview(button("Clear all data", #selector(clearHistory)))
        historyActions.addArrangedSubview(button("Rebuild database", #selector(rebuildHistory)))
        content.addArrangedSubview(historyActions)
        window.center(); window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        start()
    }

    private func button(_ title: String, _ action: Selector) -> NSButton {
        let b = NSButton(title: title, target: self, action: action); b.bezelStyle = .rounded; return b
    }
    private func append(_ text: String) {
        if text.contains("History maintenance completed") || text.contains("History maintenance failed") || text.contains("Agentik stopped") { updateHistorySize() }
        output.textStorage?.append(NSAttributedString(string: text, attributes: [.font: NSFont.monospacedSystemFont(ofSize: 12, weight: .regular), .foregroundColor: NSColor.textColor]))
        if output.string.utf16.count > 100_000 { output.textStorage?.deleteCharacters(in: NSRange(location: 0, length: 50_000)) }
        output.scrollToEndOfDocument(nil)
    }
    private func start() {
        guard process == nil else { return }
        stdoutBuffer.removeAll(); invitation = ""; qr.image = nil
        let child = Process()
        child.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/agentik-daemon")
        child.arguments = ["-data-dir", historyDirectory.path]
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
                self.qr.image = nil; self.invitation = ""; self.showConnections("[]")
                self.state.stringValue = child.terminationStatus == 0 ? "Stopped" : "Stopped — see the details below"
                self.toggle.title = "Start Agentik"; self.toggle.isEnabled = true
                self.append("\nAgentik stopped (exit \(child.terminationStatus)).\n")
                if self.quitting { NSApp.reply(toApplicationShouldTerminate: true) }
            }
        }
        do {
            try child.run(); process = child; send("connections"); send("get-name")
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
            if line.hasPrefix("AGENTIK_PAIRING:") {
                let json = String(line.dropFirst("AGENTIK_PAIRING:".count))
                DispatchQueue.main.async { self.showPairing(json) }
            } else if line.hasPrefix("AGENTIK_NAME:") {
                let json = String(line.dropFirst("AGENTIK_NAME:".count))
                if let data = json.data(using: .utf8), let name = try? JSONDecoder().decode(String.self, from: data) { computerName.stringValue = name; if savingName { nameFeedback.stringValue = "Saved. Your phone will show “\(name)”."; savingName = false } }
            } else if line.hasPrefix("Name was not saved:") {
                savingName = false; nameFeedback.stringValue = line
            } else if line.hasPrefix("AGENTIK_CONNECTIONS:") {
                showConnections(String(line.dropFirst("AGENTIK_CONNECTIONS:".count)))
            } else if line.hasPrefix("AGENTIK1:") {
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
    private func showPairing(_ json: String) {
        guard let data = json.data(using: .utf8), let info = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let id = info["id"] as? String else { return }
        let alert = NSAlert()
        alert.messageText = "Allow this phone to connect?"
        let name = (info["name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Name not provided"
        let telegram = (info["telegram_user_id"] as? Int).flatMap { $0 > 0 ? String($0) : nil } ?? "Not available"
        alert.informativeText = "Phone: \(name)\nTelegram ID: \(telegram)\nUsername: \(info["telegram_username"] as? String ?? "")\nKey fingerprint: \(info["fingerprint"] as? String ?? "")\nRequested: \(info["requested_at"] as? String ?? "")\nExpires: \(info["expires_at"] as? String ?? "")\n\nCompare the fingerprint with your phone. Allowing grants access to agents, files and a terminal on this computer."
        alert.addButton(withTitle: "Reject")
        alert.addButton(withTitle: "Allow")
        NSApp.activate(ignoringOtherApps: true)
        let allowed = alert.runModal() == .alertSecondButtonReturn
        guard let encoded = try? JSONSerialization.data(withJSONObject: ["id": id, "allow": allowed]), let command = String(data: encoded, encoding: .utf8) else { return }
        send("pair-decision " + command)
        if allowed { invitation = ""; qr.image = nil }
        send("connections")
    }
    private func send(_ text: String) {
        guard process?.isRunning == true, let handle = input?.fileHandleForWriting else { return }
        do { try handle.write(contentsOf: Data((text + "\n").utf8)) }
        catch { append("Could not send command: \(error.localizedDescription)\n") }
    }
    private func updateHistorySize() {
        func allocatedBytes(_ name: String) -> Int64 {
            guard let values = try? historyDirectory.appendingPathComponent(name).resourceValues(forKeys: [.totalFileAllocatedSizeKey, .fileAllocatedSizeKey, .fileSizeKey]),
                  let bytes = values.totalFileAllocatedSize ?? values.fileAllocatedSize ?? values.fileSize else { return 0 }
            return Int64(bytes)
        }
        func size(_ bytes: Int64) -> String {
            ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
        }
        let database = allocatedBytes("agentik.db")
        let journal = allocatedBytes("agentik.db-wal")
        let sharedMemory = allocatedBytes("agentik.db-shm")
        historySize.stringValue = "Database: \(size(database)) · Working journal: \(size(journal))\nTotal on disk: \(size(database + journal + sharedMemory)). Includes device settings; the journal can grow with no chats."
        historySize.toolTip = "The database includes device pairings and folders. The working journal grows during normal use, even when chat history is empty. Total includes SQLite shared memory."
    }
    private func confirmHistoryMaintenance(rebuild: Bool) {
        guard process?.isRunning == true else {
            let notice = NSAlert(); notice.messageText = "Start Agentik first"; notice.runModal(); return
        }
        let alert = NSAlert()
        alert.messageText = rebuild ? "Rebuild history database?" : "Clear all data?"
        alert.informativeText = "All Agentik chats will be permanently deleted. Saved folder entries will also be deleted. Paired devices and files on disk will be kept. This operation cannot run while an agent is responding."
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
    private struct PhoneConnection: Decodable { let id: String; let label: String; let status: String; let client_id: Int?; let fingerprint: String?; let telegram_user_id: Int?; let paired_at: String?; let connected_at: String? }
    private func showConnections(_ json: String) {
        guard json != connectionsSnapshot, let data = json.data(using: .utf8), let phones = try? JSONDecoder().decode([PhoneConnection].self, from: data) else { return }
        connectionsSnapshot = json
        for view in connections.arrangedSubviews { connections.removeArrangedSubview(view); view.removeFromSuperview() }
        if phones.isEmpty { connections.addArrangedSubview(NSTextField(labelWithString: "No phones connected")) }
        for phone in phones {
            let row = NSStackView(); row.orientation = .horizontal; row.spacing = 12
            let text = NSTextField(labelWithString: "\(phone.label) · \(phone.status)")
            text.lineBreakMode = .byTruncatingTail
            text.toolTip = "Connection " + phone.id
            row.addArrangedSubview(text)
            if let clientID = phone.client_id {
                let rename = button("Rename", #selector(renamePhone(_:)))
                rename.tag = clientID
                rename.toolTip = phone.label
                row.addArrangedSubview(rename)
            }
            let details = button("Details", #selector(phoneDetails(_:)))
            details.toolTip = "Phone: \(phone.label)\nStatus: \(phone.status)\nPaired: \(phone.paired_at ?? "Not available")\nConnection started: \(phone.connected_at ?? "Not available")\nTelegram ID: \(phone.telegram_user_id.map(String.init) ?? "Not available")\nKey fingerprint: \(phone.fingerprint ?? "Not available")\n\nHardware model, phone number and battery level are not available."
            row.addArrangedSubview(details)
            let disconnect = button("Disconnect", #selector(disconnectPhone(_:)))
            disconnect.identifier = NSUserInterfaceItemIdentifier(phone.id)
            row.addArrangedSubview(disconnect)
            connections.addArrangedSubview(row)
            row.widthAnchor.constraint(equalTo: connections.widthAnchor).isActive = true
        }
    }
    @objc private func phoneDetails(_ sender: NSButton) {
        let alert = NSAlert(); alert.messageText = "Phone details"; alert.informativeText = sender.toolTip ?? ""; alert.runModal()
    }
    @objc private func renamePhone(_ sender: NSButton) {
        let alert = NSAlert()
        alert.messageText = "Phone name"
        alert.informativeText = "Shown on this computer. Use 1–64 characters. Renaming keeps the phone connected."
        let input = NSTextField(string: sender.toolTip ?? "")
        input.frame = NSRect(x: 0, y: 0, width: 300, height: 24)
        alert.accessoryView = input
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = input
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        let name = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.unicodeScalars.count <= 64, name.rangeOfCharacter(from: .controlCharacters) == nil else {
            let error = NSAlert(); error.messageText = "Use 1–64 characters on one line"; error.runModal(); return
        }
        guard let data = try? JSONSerialization.data(withJSONObject: ["client_id": sender.tag, "name": name]),
              let json = String(data: data, encoding: .utf8) else { return }
        send("rename-phone " + json)
        send("connections")
    }
    @objc private func disconnectPhone(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue else { return }
        send("disconnect " + id); send("connections")
    }
    @objc private func disconnectAll() { send("disconnect-all"); send("connections") }
    @objc private func resetAccess() {
        guard process?.isRunning == true else { return }
        let alert = NSAlert()
        alert.messageText = "Reset access for every phone?"
        alert.informativeText = "All phones will be disconnected and their old access will be removed. Old QR codes will stop working. Each phone must scan the new QR and be approved again. Chat history will be kept."
        alert.alertStyle = .warning
        alert.addButton(withTitle: "Cancel"); alert.addButton(withTitle: "Reset access")
        if alert.runModal() == .alertSecondButtonReturn { send("reset-access"); send("connections") }
    }
    @objc private func saveComputerName() {
        guard process?.isRunning == true else { nameFeedback.stringValue = "Start Agentik to save the name."; return }
        savingName = true
        nameFeedback.stringValue = "Saving…"
        guard let data = try? JSONEncoder().encode(computerName.stringValue), let json = String(data: data, encoding: .utf8) else { return }
        send("set-name " + json)
    }
    @objc private func newQR() { send("pair") }
    @objc private func status() { send("status") }
    @objc private func copyInvitation() {
        guard !invitation.isEmpty else { return }
        let alert = NSAlert()
        alert.messageText = "Copy pairing invitation?"
        alert.informativeText = "Clipboard managers or device sync may retain it. Paste only into Agentik. The clipboard will be cleared after 30 seconds if unchanged."
        alert.addButton(withTitle: "Cancel"); alert.addButton(withTitle: "Copy")
        guard alert.runModal() == .alertSecondButtonReturn else { return }
        let clipboard = NSPasteboard.general
        let item = NSPasteboardItem()
        item.setString(invitation, forType: .string)
        for type in ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType", "org.nspasteboard.AutoGeneratedType"] {
            item.setData(Data(), forType: NSPasteboard.PasteboardType(type))
        }
        clipboard.clearContents(); clipboard.writeObjects([item])
        let generation = clipboard.changeCount
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) {
            if clipboard.changeCount == generation { clipboard.clearContents() }
        }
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
