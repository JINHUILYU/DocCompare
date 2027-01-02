import AppKit
import WebKit
import UniformTypeIdentifiers
import CryptoKit

// MARK: - GitHub Release Auto-Updater
struct ReleaseInfo {
    let tagName: String
    let version: String
    let htmlURL: URL
    let notes: String
    let appZipURL: URL?
    let appZipName: String?
    let sha256URL: URL?
}

final class GitHubUpdater: NSObject, URLSessionDownloadDelegate {
    static let repoSlug = "JINHUILYU/DocCompare"
    static let releasesPageURL = URL(string: "https://github.com/JINHUILYU/DocCompare/releases")!

    weak var hostWindow: NSWindow?
    var onUpdateDetected: ((ReleaseInfo) -> Void)?

    private(set) var cachedRelease: ReleaseInfo?
    private var downloadTask: URLSessionDownloadTask?
    private var downloadSession: URLSession?
    private var activeRelease: ReleaseInfo?
    private var expectedSHA256: String?

    // Progress Sheet UI
    private var progressPanel: NSPanel?
    private var progressBar: NSProgressIndicator?
    private var progressLabel: NSTextField?

    var currentVersion: String {
        return (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.0.0"
    }

    static func isVersion(_ remote: String, newerThan local: String) -> Bool {
        func parseParts(_ v: String) -> [Int] {
            let clean = v.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "^[vV]", with: "", options: .regularExpression)
                .split(separator: "-").first.map(String.init) ?? v
            return clean.split(separator: ".").map { Int($0) ?? 0 }
        }
        let r = parseParts(remote)
        let l = parseParts(local)
        let count = max(r.count, l.count)
        for i in 0..<count {
            let rv = i < r.count ? r[i] : 0
            let lv = i < l.count ? l[i] : 0
            if rv != lv { return rv > lv }
        }
        return false
    }

    func checkForUpdates(silent: Bool) {
        guard let apiURL = URL(string: "https://api.github.com/repos/\(Self.repoSlug)/releases/latest") else { return }
        var req = URLRequest(url: apiURL)
        req.timeoutInterval = 12
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("DocCompare-macOS/\(currentVersion)", forHTTPHeaderField: "User-Agent")

        URLSession.shared.dataTask(with: req) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if let error = error {
                    if !silent {
                        self.promptNetworkFallback("无法连接 GitHub 检查更新：\(error.localizedDescription)")
                    }
                    return
                }
                guard let http = response as? HTTPURLResponse,
                      (200...299).contains(http.statusCode),
                      let data = data,
                      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let tagName = json["tag_name"] as? String else {
                    if !silent {
                        self.promptNetworkFallback("获取 GitHub 最新版本信息失败，请稍后重试。")
                    }
                    return
                }

                let cleanVer = tagName.replacingOccurrences(of: "^[vV]", with: "", options: .regularExpression)
                let htmlStr = (json["html_url"] as? String) ?? Self.releasesPageURL.absoluteString
                let htmlURL = URL(string: htmlStr) ?? Self.releasesPageURL
                let notes = (json["body"] as? String) ?? "暂无详细更新说明。"

                var zipURL: URL?
                var zipName: String?
                var shaURL: URL?

                if let assets = json["assets"] as? [[String: Any]] {
                    for asset in assets {
                        guard let name = asset["name"] as? String,
                              let dlStr = asset["browser_download_url"] as? String,
                              let dlURL = URL(string: dlStr) else { continue }
                        if name.hasSuffix(".app.zip") {
                            zipURL = dlURL
                            zipName = name
                        } else if name == "SHA256SUMS.txt" {
                            shaURL = dlURL
                        }
                    }
                }

                let info = ReleaseInfo(
                    tagName: tagName,
                    version: cleanVer,
                    htmlURL: htmlURL,
                    notes: notes,
                    appZipURL: zipURL,
                    appZipName: zipName,
                    sha256URL: shaURL
                )

                if Self.isVersion(info.version, newerThan: self.currentVersion) {
                    self.cachedRelease = info
                    self.onUpdateDetected?(info)
                    let skipped = UserDefaults.standard.string(forKey: "DocCompareSkippedVersion")
                    if !silent || skipped != info.version {
                        self.presentUpdateAvailableAlert(info)
                    }
                } else if !silent {
                    let alert = NSAlert()
                    alert.messageText = "当前已是最新版本"
                    alert.informativeText = "你正在使用的 DocCompare v\(self.currentVersion) 已是 GitHub 上的最新发布版本。"
                    alert.alertStyle = .informational
                    alert.addButton(withTitle: "好")
                    self.runAlert(alert)
                }
            }
        }.resume()
    }

    func presentCachedOrCheck() {
        if let info = cachedRelease, Self.isVersion(info.version, newerThan: currentVersion) {
            presentUpdateAvailableAlert(info)
        } else {
            checkForUpdates(silent: false)
        }
    }

    func presentUpdateAvailableAlert(_ info: ReleaseInfo) {
        let alert = NSAlert()
        alert.messageText = "发现新版本 DocCompare \(info.tagName)"
        alert.informativeText = "当前版本：v\(currentVersion)  →  最新版本：v\(info.version)\n更新过程中会自动保留你所有的对比历史记录。"
        alert.alertStyle = .informational

        // Scrollable release notes accessory view
        let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 440, height: 170))
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder

        let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 420, height: 170))
        textView.isEditable = false
        textView.isSelectable = true
        textView.textContainerInset = NSSize(width: 8, height: 8)
        textView.font = NSFont.systemFont(ofSize: 12.5)
        textView.string = info.notes
        scroll.documentView = textView
        alert.accessoryView = scroll

        if info.appZipURL != nil {
            alert.addButton(withTitle: "立即下载并更新")
            alert.addButton(withTitle: "稍后提醒")
            alert.addButton(withTitle: "跳过此版本")
        } else {
            alert.addButton(withTitle: "前往 GitHub 下载")
            alert.addButton(withTitle: "稍后提醒")
        }

        let handleChoice: (NSApplication.ModalResponse) -> Void = { [weak self] resp in
            guard let self = self else { return }
            if info.appZipURL != nil {
                if resp == .alertFirstButtonReturn {
                    self.startInAppUpdate(info)
                } else if resp == .alertThirdButtonReturn {
                    UserDefaults.standard.set(info.version, forKey: "DocCompareSkippedVersion")
                }
            } else if resp == .alertFirstButtonReturn {
                NSWorkspace.shared.open(info.htmlURL)
            }
        }

        if let win = hostWindow {
            alert.beginSheetModal(for: win, completionHandler: handleChoice)
        } else {
            handleChoice(alert.runModal())
        }
    }

    private func startInAppUpdate(_ info: ReleaseInfo) {
        guard let zipURL = info.appZipURL else {
            NSWorkspace.shared.open(info.htmlURL)
            return
        }

        let appPath = Bundle.main.bundleURL.path
        let parentDir = (appPath as NSString).deletingLastPathComponent
        if appPath.hasPrefix("/Volumes/") || !FileManager.default.isWritableFile(atPath: parentDir) {
            let alert = NSAlert()
            alert.messageText = "当前目录不支持原地覆盖更新"
            alert.informativeText = "请先将 DocCompare.app 拖入系统的“应用程序 (/Applications)”文件夹中运行，或直接打开 GitHub 页面下载新版安装包。"
            alert.addButton(withTitle: "前往 GitHub 下载")
            alert.addButton(withTitle: "取消")
            if alert.runModal() == .alertFirstButtonReturn {
                NSWorkspace.shared.open(info.htmlURL)
            }
            return
        }

        activeRelease = info
        expectedSHA256 = nil
        showProgressSheet(title: "正在准备更新 DocCompare \(info.tagName)...")

        // Fetch SHA256SUMS.txt first if available, then download .app.zip
        if let shaURL = info.sha256URL, let zipName = info.appZipName {
            var req = URLRequest(url: shaURL)
            req.timeoutInterval = 10
            req.cachePolicy = .reloadIgnoringLocalCacheData
            URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
                if let data = data, let text = String(data: data, encoding: .utf8) {
                    for line in text.components(separatedBy: .newlines) {
                        let parts = line.trimmingCharacters(in: .whitespaces).split(whereSeparator: { $0.isWhitespace })
                        if parts.count >= 2, String(parts.last!) == zipName {
                            self?.expectedSHA256 = String(parts.first!).lowercased()
                            break
                        }
                    }
                }
                DispatchQueue.main.async {
                    self?.beginZipDownload(url: zipURL)
                }
            }.resume()
        } else {
            beginZipDownload(url: zipURL)
        }
    }

    private func beginZipDownload(url: URL) {
        progressLabel?.stringValue = "正在从 GitHub 下载更新包..."
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForResource = 180
        let session = URLSession(configuration: cfg, delegate: self, delegateQueue: .main)
        downloadSession = session
        let task = session.downloadTask(with: url)
        downloadTask = task
        task.resume()
    }

    // MARK: - URLSessionDownloadDelegate
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        if totalBytesExpectedToWrite > 0 {
            let pct = Double(totalBytesWritten) / Double(totalBytesExpectedToWrite) * 100.0
            progressBar?.isIndeterminate = false
            progressBar?.doubleValue = pct
            let mbDone = Double(totalBytesWritten) / 1_048_576.0
            let mbTotal = Double(totalBytesExpectedToWrite) / 1_048_576.0
            progressLabel?.stringValue = String(format: "正在下载更新包... %.0f%% (%.2f MB / %.2f MB)", pct, mbDone, mbTotal)
        } else {
            let mbDone = Double(totalBytesWritten) / 1_048_576.0
            progressLabel?.stringValue = String(format: "正在下载更新包... %.2f MB", mbDone)
        }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent("DocCompareUpdate-\(UUID().uuidString)", isDirectory: true)
        let savedZip = tempRoot.appendingPathComponent("update.app.zip")
        let extractDir = tempRoot.appendingPathComponent("extracted", isDirectory: true)

        do {
            try FileManager.default.createDirectory(at: extractDir, withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: location, to: savedZip)
        } catch {
            closeProgressSheet()
            promptNetworkFallback("保存更新包失败：\(error.localizedDescription)")
            return
        }

        progressBar?.isIndeterminate = true
        progressBar?.startAnimation(nil)
        progressLabel?.stringValue = "正在校验完整性并安装新版本..."

        let expectedHash = expectedSHA256
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            // 1. Optional SHA-256 verification
            if let expected = expectedHash, !expected.isEmpty {
                guard let zipData = try? Data(contentsOf: savedZip) else {
                    DispatchQueue.main.async {
                        self?.closeProgressSheet()
                        self?.promptNetworkFallback("读取下载的更新包失败。")
                    }
                    return
                }
                let actual = SHA256.hash(data: zipData).map { String(format: "%02x", $0) }.joined().lowercased()
                if actual != expected {
                    try? FileManager.default.removeItem(at: tempRoot)
                    DispatchQueue.main.async {
                        self?.closeProgressSheet()
                        self?.promptNetworkFallback("更新包 SHA-256 校验不一致，已中止安装以保护系统安全。")
                    }
                    return
                }
            }

            // 2. Extract .app.zip with /usr/bin/ditto
            let ditto = Process()
            ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
            ditto.arguments = ["-x", "-k", savedZip.path, extractDir.path]
            try? ditto.run()
            ditto.waitUntilExit()

            let newAppURL = extractDir.appendingPathComponent("DocCompare.app", isDirectory: true)
            let newExecURL = newAppURL.appendingPathComponent("Contents/MacOS/DocCompare")
            guard ditto.terminationStatus == 0,
                  FileManager.default.isExecutableFile(atPath: newExecURL.path) else {
                try? FileManager.default.removeItem(at: tempRoot)
                DispatchQueue.main.async {
                    self?.closeProgressSheet()
                    self?.promptNetworkFallback("解压更新包失败，请前往 GitHub Releases 手动下载安装。")
                }
                return
            }

            // 3. Clear quarantine extended attributes on extracted bundle
            let xattr = Process()
            xattr.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
            xattr.arguments = ["-cr", newAppURL.path]
            try? xattr.run()
            xattr.waitUntilExit()

            DispatchQueue.main.async {
                self?.closeProgressSheet()
                self?.launchAtomicSwapAndRestart(newAppURL: newAppURL, tempRoot: tempRoot)
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error = error as NSError? else { return }
        if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled {
            return
        }
        closeProgressSheet()
        promptNetworkFallback("下载更新包失败：\(error.localizedDescription)")
    }

    private func launchAtomicSwapAndRestart(newAppURL: URL, tempRoot: URL) {
        let targetAppPath = Bundle.main.bundleURL.path
        let currentPID = ProcessInfo.processInfo.processIdentifier
        let scriptURL = tempRoot.appendingPathComponent("apply_update.sh")

        let script = """
        #!/bin/zsh
        OLD_PID=\(currentPID)
        TARGET_APP="\(targetAppPath)"
        NEW_APP="\(newAppURL.path)"
        TEMP_ROOT="\(tempRoot.path)"
        BAK_APP="${TARGET_APP}.updating_bak"

        for i in {1..50}; do
          if ! kill -0 "$OLD_PID" 2>/dev/null; then
            break
          fi
          sleep 0.15
        done

        rm -rf "$BAK_APP"
        if mv "$TARGET_APP" "$BAK_APP" 2>/dev/null; then
          if mv "$NEW_APP" "$TARGET_APP" 2>/dev/null; then
            rm -rf "$BAK_APP"
          else
            mv "$BAK_APP" "$TARGET_APP" 2>/dev/null
          fi
        fi
        /usr/bin/open "$TARGET_APP"
        rm -rf "$TEMP_ROOT"
        """

        do {
            try script.write(to: scriptURL, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: scriptURL.path)
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/bin/zsh")
            proc.arguments = [scriptURL.path]
            try proc.run()
            NSApp.terminate(nil)
        } catch {
            promptNetworkFallback("启动更新安装程序失败：\(error.localizedDescription)")
        }
    }

    // MARK: - Progress UI Helpers
    private func showProgressSheet(title: String) {
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 420, height: 130),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 420, height: 130))

        let titleLbl = NSTextField(labelWithString: title)
        titleLbl.font = NSFont.boldSystemFont(ofSize: 13.5)
        titleLbl.frame = NSRect(x: 20, y: 90, width: 380, height: 22)
        content.addSubview(titleLbl)

        let bar = NSProgressIndicator(frame: NSRect(x: 20, y: 60, width: 380, height: 18))
        bar.isIndeterminate = true
        bar.minValue = 0
        bar.maxValue = 100
        bar.startAnimation(nil)
        content.addSubview(bar)

        let subLbl = NSTextField(labelWithString: "正在连接 GitHub...")
        subLbl.font = NSFont.systemFont(ofSize: 12)
        subLbl.textColor = .secondaryLabelColor
        subLbl.frame = NSRect(x: 20, y: 34, width: 280, height: 18)
        content.addSubview(subLbl)

        let cancelBtn = NSButton(title: "取消", target: self, action: #selector(cancelDownload))
        cancelBtn.bezelStyle = .rounded
        cancelBtn.frame = NSRect(x: 320, y: 14, width: 82, height: 28)
        content.addSubview(cancelBtn)

        panel.contentView = content
        progressPanel = panel
        progressBar = bar
        progressLabel = subLbl

        if let win = hostWindow {
            win.beginSheet(panel, completionHandler: nil)
        } else {
            panel.makeKeyAndOrderFront(nil)
        }
    }

    @objc private func cancelDownload() {
        downloadTask?.cancel()
        downloadSession?.invalidateAndCancel()
        closeProgressSheet()
    }

    private func closeProgressSheet() {
        if let panel = progressPanel {
            if let win = hostWindow {
                win.endSheet(panel)
            }
            panel.orderOut(nil)
        }
        progressPanel = nil
        progressBar = nil
        progressLabel = nil
    }

    private func promptNetworkFallback(_ msg: String) {
        let alert = NSAlert()
        alert.messageText = "检查更新提示"
        alert.informativeText = msg
        alert.alertStyle = .warning
        alert.addButton(withTitle: "打开 GitHub Releases 页面")
        alert.addButton(withTitle: "关闭")
        if let win = hostWindow {
            alert.beginSheetModal(for: win) { resp in
                if resp == .alertFirstButtonReturn {
                    NSWorkspace.shared.open(Self.releasesPageURL)
                }
            }
        } else if alert.runModal() == .alertFirstButtonReturn {
            NSWorkspace.shared.open(Self.releasesPageURL)
        }
    }

    private func runAlert(_ alert: NSAlert) {
        if let win = hostWindow {
            alert.beginSheetModal(for: win, completionHandler: nil)
        } else {
            alert.runModal()
        }
    }
}

// MARK: - Drag-Aware WKWebView Subclass
final class DropAwareWebView: WKWebView {
    weak var bridgeDelegate: AppController?

    override init(frame: CGRect, configuration: WKWebViewConfiguration) {
        super.init(frame: frame, configuration: configuration)
        registerForDraggedTypes([.fileURL])
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func extractFileURLs(from info: NSDraggingInfo) -> [URL] {
        let pb = info.draggingPasteboard
        guard let objs = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] else {
            return []
        }
        return objs.filter { url in
            var isDir: ObjCBool = false
            return FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) && !isDir.boolValue
        }
    }

    private func cssPoint(from info: NSDraggingInfo) -> CGPoint {
        let pt = convert(info.draggingLocation, from: nil)
        let y = isFlipped ? pt.y : (bounds.height - pt.y)
        return CGPoint(x: pt.x, y: y)
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        let urls = extractFileURLs(from: sender)
        if !urls.isEmpty {
            let pt = cssPoint(from: sender)
            bridgeDelegate?.notifyDragHover(x: pt.x, y: pt.y, active: true)
            return .copy
        }
        return super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        let urls = extractFileURLs(from: sender)
        if !urls.isEmpty {
            let pt = cssPoint(from: sender)
            bridgeDelegate?.notifyDragHover(x: pt.x, y: pt.y, active: true)
            return .copy
        }
        return super.draggingUpdated(sender)
    }

    override func draggingExited(_ sender: NSDraggingInfo?) {
        bridgeDelegate?.notifyDragHover(x: 0, y: 0, active: false)
        super.draggingExited(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let urls = extractFileURLs(from: sender)
        if !urls.isEmpty {
            let pt = cssPoint(from: sender)
            bridgeDelegate?.handleDroppedFiles(urls: urls, x: pt.x, y: pt.y)
            return true
        }
        return super.performDragOperation(sender)
    }
}

// MARK: - Main Application Controller
final class AppController: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private struct FileSignature: Equatable {
        let mtimeMs: Int64
        let size: Int64
    }

    var window: NSWindow!
    var webView: DropAwareWebView!
    private var recentSubmenu: NSMenu!
    private let updater = GitHubUpdater()
    private var isWebReady = false
    private var pendingOpenURLs: [URL] = []
    private var historyEntries: [[String: Any]] = []
    private let maxUnpinnedHistory = 40

    // External File Change Watcher State (Hybrid 1.2s Stat + Focus Check + 350ms Settle Guard)
    private var watchedLeftPath: String?
    private var watchedRightPath: String?
    private var watchedLeftBaseline: FileSignature?
    private var watchedRightBaseline: FileSignature?
    private var lastLoadedSignatures: [String: FileSignature] = [:]
    private var lastNotifiedToken: String?
    private var fileWatchTimer: Timer?
    private var pendingSettleWorkItem: DispatchWorkItem?
    private var inFlightProbeLeft: FileSignature?
    private var inFlightProbeRight: FileSignature?
    private var isSettleInFlight = false
    private var watchGeneration: UInt64 = 0
    private var leftZeroSizeStreak = 0
    private var rightZeroSizeStreak = 0
    private var leftZeroLastCheckTime: TimeInterval = 0
    private var rightZeroLastCheckTime: TimeInterval = 0
    private var lastFocusProbeTime: TimeInterval = 0

    private lazy var mtimeFormatter: DateFormatter = {
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.timeZone = .autoupdatingCurrent
        fmt.dateFormat = "HH:mm:ss"
        return fmt
    }()

    private lazy var supportDir: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let dir = base.appendingPathComponent("DocCompare", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    private lazy var snapshotsDir: URL = {
        let dir = supportDir.appendingPathComponent("snapshots", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    private var historyFileURL: URL {
        return supportDir.appendingPathComponent("history.json")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        loadHistoryFromDisk()
        setupMainMenu()
        rebuildRecentMenu()
        setupMainWindow()
        setupFileWatchFocusObservers()
        updater.hostWindow = window
        updater.onUpdateDetected = { [weak self] info in
            self?.notifyWebUpdateBadge(info.tagName)
        }
        loadBundledWebUI()

        let cliArgs = Array(CommandLine.arguments.dropFirst()).filter { !$0.hasPrefix("-") }
        if !cliArgs.isEmpty {
            let urls = cliArgs.map { URL(fileURLWithPath: ($0 as NSString).expandingTildeInPath) }
                .filter { FileManager.default.fileExists(atPath: $0.path) }
            if !urls.isEmpty {
                enqueueOrOpenURLs(urls)
            }
        }

        NSApp.activate(ignoringOtherApps: true)

        // Non-blocking background check for new GitHub Releases after launch
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
            self?.updater.checkForUpdates(silent: true)
        }
    }

    private func notifyWebUpdateBadge(_ tag: String) {
        guard isWebReady else { return }
        let safeTag = tag.replacingOccurrences(of: "'", with: "")
        webView.evaluateJavaScript("window.NativeHost && window.NativeHost.notifyUpdateAvailable('\(safeTag)');", completionHandler: nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopFileWatchTimer()
        NotificationCenter.default.removeObserver(self)
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        let valid = urls.filter { url in
            var isDir: ObjCBool = false
            return FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) && !isDir.boolValue
        }
        if !valid.isEmpty {
            enqueueOrOpenURLs(valid)
            NSApp.activate(ignoringOtherApps: true)
        }
    }

    private func enqueueOrOpenURLs(_ urls: [URL]) {
        if isWebReady {
            deliverURLsToWeb(urls)
        } else {
            pendingOpenURLs.append(contentsOf: urls)
        }
    }

    // MARK: - Persistent History Storage
    private func snapshotFileURL(for id: String) -> URL {
        let digest = SHA256.hash(data: Data(id.utf8))
        let hex = digest.map { String(format: "%02x", $0) }.joined()
        return snapshotsDir.appendingPathComponent("\(hex).json")
    }

    private func sortHistory(_ list: [[String: Any]]) -> [[String: Any]] {
        return list.sorted { a, b in
            let pinA = (a["pinned"] as? Bool) ?? false
            let pinB = (b["pinned"] as? Bool) ?? false
            if pinA != pinB { return pinA && !pinB }
            let tA = (a["updatedAt"] as? NSNumber)?.doubleValue ?? 0
            let tB = (b["updatedAt"] as? NSNumber)?.doubleValue ?? 0
            return tA > tB
        }
    }

    private func loadHistoryFromDisk() {
        guard FileManager.default.fileExists(atPath: historyFileURL.path),
              let data = try? Data(contentsOf: historyFileURL),
              let arr = try? JSONSerialization.jsonObject(with: data, options: []) as? [[String: Any]] else {
            historyEntries = []
            return
        }
        historyEntries = sortHistory(arr)
    }

    private func persistHistoryToDisk() {
        historyEntries = sortHistory(historyEntries)
        var unpinnedCount = 0
        var kept: [[String: Any]] = []
        var removedIds: [String] = []

        for entry in historyEntries {
            let pinned = (entry["pinned"] as? Bool) ?? false
            if pinned {
                kept.append(entry)
            } else {
                unpinnedCount += 1
                if unpinnedCount <= maxUnpinnedHistory {
                    kept.append(entry)
                } else if let id = entry["id"] as? String {
                    removedIds.append(id)
                }
            }
        }
        historyEntries = kept
        for id in removedIds {
            try? FileManager.default.removeItem(at: snapshotFileURL(for: id))
        }

        if let data = try? JSONSerialization.data(withJSONObject: historyEntries, options: [.prettyPrinted]) {
            try? data.write(to: historyFileURL, options: .atomic)
        }
        rebuildRecentMenu()
    }

    private func pushHistoryListToWeb() {
        guard isWebReady, let jsonStr = jsonLiteral(for: historyEntries) else { return }
        webView.evaluateJavaScript("window.NativeHost && window.NativeHost.receiveHistoryList(\(jsonStr));", completionHandler: nil)
    }

    private func saveHistoryEntry(meta: [String: Any], snapshot: [String: Any]?) {
        guard let id = meta["id"] as? String else { return }
        if let idx = historyEntries.firstIndex(where: { ($0["id"] as? String) == id }) {
            historyEntries[idx] = meta
        } else {
            historyEntries.insert(meta, at: 0)
        }
        if let snap = snapshot,
           let snapData = try? JSONSerialization.data(withJSONObject: snap, options: []) {
            try? snapData.write(to: snapshotFileURL(for: id), options: .atomic)
        }
        persistHistoryToDisk()
        pushHistoryListToWeb()
    }

    private func togglePinHistory(id: String, pinned: Bool) {
        guard let idx = historyEntries.firstIndex(where: { ($0["id"] as? String) == id }) else { return }
        historyEntries[idx]["pinned"] = pinned
        persistHistoryToDisk()
        pushHistoryListToWeb()
    }

    private func deleteHistoryEntry(id: String) {
        historyEntries.removeAll { ($0["id"] as? String) == id }
        try? FileManager.default.removeItem(at: snapshotFileURL(for: id))
        persistHistoryToDisk()
        pushHistoryListToWeb()
    }

    private func clearHistory(keepPinned: Bool) {
        let toRemove = historyEntries.filter { entry in
            if keepPinned, (entry["pinned"] as? Bool) == true { return false }
            return true
        }
        for entry in toRemove {
            if let id = entry["id"] as? String {
                try? FileManager.default.removeItem(at: snapshotFileURL(for: id))
            }
        }
        if keepPinned {
            historyEntries = historyEntries.filter { ($0["pinned"] as? Bool) == true }
        } else {
            historyEntries.removeAll()
        }
        persistHistoryToDisk()
        pushHistoryListToWeb()
    }

    private func openHistoryById(_ id: String) {
        let entry = historyEntries.first { ($0["id"] as? String) == id }
        let leftPath = entry?["leftPath"] as? String
        let rightPath = entry?["rightPath"] as? String

        if let lp = leftPath, !lp.isEmpty,
           let rp = rightPath, !rp.isEmpty,
           FileManager.default.fileExists(atPath: lp),
           FileManager.default.fileExists(atPath: rp) {
            let urlA = URL(fileURLWithPath: lp)
            let urlB = URL(fileURLWithPath: rp)
            guard let itemA = encodeFileItem(url: urlA),
                  let itemB = encodeFileItem(url: urlB),
                  let jsonA = jsonLiteral(for: itemA),
                  let jsonB = jsonLiteral(for: itemB) else { return }
            webView.evaluateJavaScript("window.NativeHost.loadNativePair(\(jsonA), \(jsonB), false);", completionHandler: nil)
            return
        }

        let snapURL = snapshotFileURL(for: id)
        if FileManager.default.fileExists(atPath: snapURL.path),
           let snapData = try? Data(contentsOf: snapURL),
           let snapStr = String(data: snapData, encoding: .utf8) {
            let metaJson = (entry != nil ? jsonLiteral(for: entry!) : nil) ?? "null"
            let hadDiskPaths = (leftPath != nil && !(leftPath!.isEmpty)) || (rightPath != nil && !(rightPath!.isEmpty))
            let noticeLiteral = hadDiskPaths ? "'原路径文件已被移动或重命名，已为你加载上次保存的历史快照数据。'" : "null"
            webView.evaluateJavaScript("window.NativeHost.restoreHistorySnapshot(\(snapStr), \(metaJson), \(noticeLiteral));", completionHandler: nil)
        } else {
            presentError("无法打开该历史记录：原文件已被移动或删除。")
        }
    }

    // MARK: - Window & WebView Setup
    private func setupMainWindow() {
        let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width = min(1520, max(1100, screenFrame.width * 0.88))
        let height = min(960, max(720, screenFrame.height * 0.88))
        let rect = NSRect(
            x: screenFrame.midX - width / 2,
            y: screenFrame.midY - height / 2,
            width: width,
            height: height
        )

        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "DocCompare — 多格式文档与多行表格对比"
        window.minSize = NSSize(width: 860, height: 540)
        window.setFrameAutosaveName("DocCompareMainWindow")
        window.tabbingMode = .disallowed

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "nativeBridge")
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        webView = DropAwareWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.bridgeDelegate = self

        window.contentView?.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
    }

    private func loadBundledWebUI() {
        guard let resURL = Bundle.main.resourceURL else { return }
        let webDir = resURL.appendingPathComponent("web", isDirectory: true)
        let indexURL = webDir.appendingPathComponent("index.html")
        webView.loadFileURL(indexURL, allowingReadAccessTo: webDir)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        isWebReady = true
        pushHistoryListToWeb()
        if let rel = updater.cachedRelease {
            notifyWebUpdateBadge(rel.tagName)
        }
        if !pendingOpenURLs.isEmpty {
            let urls = pendingOpenURLs
            pendingOpenURLs.removeAll()
            deliverURLsToWeb(urls)
        }
    }

    // MARK: - Native Menu Bar
    private func setupMainMenu() {
        let mainMenu = NSMenu()

        // 1. App Menu
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenuItem.submenu = appMenu
        appMenu.addItem(withTitle: "关于 DocCompare", action: #selector(showAbout), keyEquivalent: "")
        appMenu.addItem(withTitle: "检查更新...", action: #selector(menuCheckForUpdates), keyEquivalent: "u")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 DocCompare", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "全部显示", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 DocCompare", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        // 2. File Menu
        let fileMenuItem = NSMenuItem()
        mainMenu.addItem(fileMenuItem)
        let fileMenu = NSMenu(title: "文件")
        fileMenuItem.submenu = fileMenu
        fileMenu.addItem(withTitle: "同时选择两个文件对比...", action: #selector(menuPickBoth), keyEquivalent: "o")
        let pickLeftItem = fileMenu.addItem(withTitle: "打开左侧基准文件...", action: #selector(menuPickLeft), keyEquivalent: "1")
        pickLeftItem.keyEquivalentModifierMask = [.command, .option]
        let pickRightItem = fileMenu.addItem(withTitle: "打开右侧对比文件...", action: #selector(menuPickRight), keyEquivalent: "2")
        pickRightItem.keyEquivalentModifierMask = [.command, .option]

        let recentMenuItem = NSMenuItem(title: "最近对比历史", action: nil, keyEquivalent: "")
        recentSubmenu = NSMenu(title: "最近对比历史")
        recentMenuItem.submenu = recentSubmenu
        fileMenu.addItem(recentMenuItem)

        let showHistoryItem = fileMenu.addItem(withTitle: "查看全部对比历史...", action: #selector(menuShowHistory), keyEquivalent: "h")
        showHistoryItem.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(withTitle: "重新从磁盘加载当前文件", action: #selector(menuReloadFiles), keyEquivalent: "r")

        fileMenu.addItem(.separator())
        let swapItem = fileMenu.addItem(withTitle: "交换左右两侧文件", action: #selector(menuSwapSides), keyEquivalent: "s")
        swapItem.keyEquivalentModifierMask = [.command, .shift]
        let pasteCompareItem = fileMenu.addItem(withTitle: "粘贴文本直接对比...", action: #selector(menuPasteCompare), keyEquivalent: "v")
        pasteCompareItem.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: "导出 HTML 对比报告...", action: #selector(menuExportReport), keyEquivalent: "s")
        fileMenu.addItem(.separator())
        let homeItem = fileMenu.addItem(withTitle: "返回首页", action: #selector(menuGoHome), keyEquivalent: "0")
        homeItem.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")

        // 3. Edit Menu
        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenuItem.submenu = editMenu
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redoItem = editMenu.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "查找与定位内容...", action: #selector(menuFocusSearch), keyEquivalent: "f")
        editMenu.addItem(withTitle: "查找下一处", action: #selector(menuFindNext), keyEquivalent: "g")
        let findPrevItem = editMenu.addItem(withTitle: "查找上一处", action: #selector(menuFindPrev), keyEquivalent: "g")
        findPrevItem.keyEquivalentModifierMask = [.command, .shift]
        let toggleSearchPaneItem = editMenu.addItem(withTitle: "切换搜索结果导航窗格", action: #selector(menuToggleSearchPane), keyEquivalent: "f")
        toggleSearchPaneItem.keyEquivalentModifierMask = [.command, .option]
        editMenu.addItem(withTitle: "跳转到指定行...", action: #selector(menuGotoLine), keyEquivalent: "l")

        // 4. View Menu
        let viewMenuItem = NSMenuItem()
        mainMenu.addItem(viewMenuItem)
        let viewMenu = NSMenu(title: "视图")
        viewMenuItem.submenu = viewMenu
        viewMenu.addItem(withTitle: "左右并排视图", action: #selector(menuLayoutSplit), keyEquivalent: "1")
        viewMenu.addItem(withTitle: "内联融合视图", action: #selector(menuLayoutUnified), keyEquivalent: "2")
        viewMenu.addItem(.separator())
        let wrapItem = viewMenu.addItem(withTitle: "切换自动换行", action: #selector(menuToggleWrap), keyEquivalent: "w")
        wrapItem.keyEquivalentModifierMask = [.command, .option]
        let diffOnlyItem = viewMenu.addItem(withTitle: "切换只看差异", action: #selector(menuToggleOnlyDiff), keyEquivalent: "d")
        diffOnlyItem.keyEquivalentModifierMask = [.command, .option]
        let hideColsItem = viewMenu.addItem(withTitle: "切换隐藏无差异列", action: #selector(menuToggleHideSameCols), keyEquivalent: "k")
        hideColsItem.keyEquivalentModifierMask = [.command, .option]
        let resetColsItem = viewMenu.addItem(withTitle: "恢复所有隐藏列与默认列顺序", action: #selector(menuResetColumns), keyEquivalent: "r")
        resetColsItem.keyEquivalentModifierMask = [.command, .option]
        let minimapItem = viewMenu.addItem(withTitle: "切换全景缩略图小窗口", action: #selector(menuToggleMinimap), keyEquivalent: "m")
        minimapItem.keyEquivalentModifierMask = [.command, .option]
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "上一处差异", action: #selector(menuPrevDiff), keyEquivalent: "[")
        viewMenu.addItem(withTitle: "下一处差异", action: #selector(menuNextDiff), keyEquivalent: "]")
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "放大对比内容", action: #selector(menuZoomIn), keyEquivalent: "=")
        viewMenu.addItem(withTitle: "缩小对比内容", action: #selector(menuZoomOut), keyEquivalent: "-")
        viewMenu.addItem(withTitle: "实际大小 (100%)", action: #selector(menuZoomReset), keyEquivalent: "0")
        let fitWidthItem = viewMenu.addItem(withTitle: "一屏看全所有列 (适配页宽)", action: #selector(menuZoomFitWidth), keyEquivalent: "0")
        fitWidthItem.keyEquivalentModifierMask = [.command, .option]
        let themeItem = viewMenu.addItem(withTitle: "切换浅色 / 深色主题", action: #selector(menuToggleTheme), keyEquivalent: "l")
        themeItem.keyEquivalentModifierMask = [.command, .shift]

        // 5. Window Menu
        let winMenuItem = NSMenuItem()
        mainMenu.addItem(winMenuItem)
        let winMenu = NSMenu(title: "窗口")
        winMenuItem.submenu = winMenu
        winMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")

        NSApp.mainMenu = mainMenu
        NSApp.windowsMenu = winMenu
    }

    private func rebuildRecentMenu() {
        guard let menu = recentSubmenu else { return }
        menu.removeAllItems()
        if historyEntries.isEmpty {
            let empty = NSMenuItem(title: "暂无最近对比记录", action: nil, keyEquivalent: "")
            empty.isEnabled = false
            menu.addItem(empty)
            return
        }

        for entry in historyEntries.prefix(15) {
            guard let id = entry["id"] as? String else { continue }
            let leftName = (entry["leftName"] as? String) ?? "旧文件"
            let rightName = (entry["rightName"] as? String) ?? "新文件"
            let pinned = ((entry["pinned"] as? Bool) == true) ? "★ " : ""
            let item = NSMenuItem(title: "\(pinned)\(leftName)  ⇄  \(rightName)", action: #selector(menuOpenRecentItem(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = id
            menu.addItem(item)
        }
        menu.addItem(.separator())
        let clearItem = NSMenuItem(title: "清空未收藏历史记录", action: #selector(menuClearRecent), keyEquivalent: "")
        clearItem.target = self
        menu.addItem(clearItem)
    }

    // MARK: - Menu Actions
    @objc private func showAbout() {
        let ver = updater.currentVersion
        let alert = NSAlert()
        alert.messageText = "DocCompare v\(ver)"
        alert.informativeText = "多格式智能文档与多行表格对比软件\n支持 Excel (.xlsx/.csv/.tsv)、Word (.docx)、Markdown (.md)、JSON 及代码文本。\n支持对比历史记忆、列宽无损缩放与 GitHub 自动更新。\n对比文档解析 100% 本地运行，数据不出本机。"
        alert.alertStyle = .informational
        alert.runModal()
    }

    @objc private func menuCheckForUpdates() {
        updater.checkForUpdates(silent: false)
    }

    @objc private func menuOpenRecentItem(_ sender: NSMenuItem) {
        if let id = sender.representedObject as? String {
            openHistoryById(id)
        }
    }

    @objc private func menuClearRecent() { clearHistory(keepPinned: true) }
    @objc private func menuShowHistory() { sendMenuCmd("showHistory") }
    @objc private func menuGoHome() { sendMenuCmd("goHome") }
    @objc private func menuReloadFiles() { sendMenuCmd("reloadFiles") }
    @objc private func menuPickBoth() { presentOpenPanel(multiple: true, targetSide: nil) }
    @objc private func menuPickLeft() { presentOpenPanel(multiple: false, targetSide: "left") }
    @objc private func menuPickRight() { presentOpenPanel(multiple: false, targetSide: "right") }
    @objc private func menuSwapSides() { sendMenuCmd("swap") }
    @objc private func menuPasteCompare() { sendMenuCmd("pasteModal") }
    @objc private func menuExportReport() { sendMenuCmd("exportReport") }
    @objc private func menuFocusSearch() { sendMenuCmd("focusSearch") }
    @objc private func menuFindNext() { sendMenuCmd("findNext") }
    @objc private func menuFindPrev() { sendMenuCmd("findPrev") }
    @objc private func menuToggleSearchPane() { sendMenuCmd("toggleSearchPane") }
    @objc private func menuGotoLine() { sendMenuCmd("gotoLine") }
    @objc private func menuLayoutSplit() { sendMenuCmd("layoutSplit") }
    @objc private func menuLayoutUnified() { sendMenuCmd("layoutUnified") }
    @objc private func menuToggleWrap() { sendMenuCmd("toggleWrap") }
    @objc private func menuToggleOnlyDiff() { sendMenuCmd("toggleOnlyDiff") }
    @objc private func menuToggleHideSameCols() { sendMenuCmd("toggleHideSameCols") }
    @objc private func menuResetColumns() { sendMenuCmd("resetColumns") }
    @objc private func menuToggleMinimap() { sendMenuCmd("toggleMinimap") }
    @objc private func menuPrevDiff() { sendMenuCmd("prevDiff") }
    @objc private func menuNextDiff() { sendMenuCmd("nextDiff") }
    @objc private func menuToggleTheme() { sendMenuCmd("toggleTheme") }
    @objc private func menuZoomIn() { sendMenuCmd("zoomIn") }
    @objc private func menuZoomOut() { sendMenuCmd("zoomOut") }
    @objc private func menuZoomReset() { sendMenuCmd("zoomReset") }
    @objc private func menuZoomFitWidth() { sendMenuCmd("zoomFitWidth") }

    private func sendMenuCmd(_ cmd: String) {
        webView.evaluateJavaScript("window.NativeHost && window.NativeHost.menuCommand('\(cmd)');", completionHandler: nil)
    }

    // MARK: - File Serialization & Delivery to JS
    private func encodeFileItem(url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url) else {
            presentError("无法读取文件: \(url.path)")
            return nil
        }
        let normalizedPath = url.path
        recordLoadedFileBaseline(path: normalizedPath, fallbackByteCount: Int64(data.count))
        return [
            "fileName": url.lastPathComponent,
            "filePath": normalizedPath,
            "base64": data.base64EncodedString()
        ]
    }

    private func jsonLiteral(for object: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: []),
              let str = String(data: data, encoding: .utf8) else {
            return nil
        }
        return str
    }

    private func deliverURLsToWeb(_ urls: [URL], forcedSide: String? = nil) {
        if urls.count >= 2 {
            guard let itemA = encodeFileItem(url: urls[0]),
                  let itemB = encodeFileItem(url: urls[1]),
                  let jsonA = jsonLiteral(for: itemA),
                  let jsonB = jsonLiteral(for: itemB) else { return }
            webView.evaluateJavaScript("window.NativeHost.loadNativePair(\(jsonA), \(jsonB), false);", completionHandler: nil)
        } else if let first = urls.first, let item = encodeFileItem(url: first), let jsonItem = jsonLiteral(for: item) {
            if let side = forcedSide {
                webView.evaluateJavaScript("window.NativeHost.loadNativeItem('\(side)', \(jsonItem));", completionHandler: nil)
            } else {
                webView.evaluateJavaScript("window.NativeHost.handleNativeDrop(0, 0, [\(jsonItem)]);", completionHandler: nil)
            }
        }
    }

    func notifyDragHover(x: CGFloat, y: CGFloat, active: Bool) {
        guard isWebReady else { return }
        let flag = active ? "true" : "false"
        webView.evaluateJavaScript("window.NativeHost && window.NativeHost.setDragHover(\(x), \(y), \(flag));", completionHandler: nil)
    }

    func handleDroppedFiles(urls: [URL], x: CGFloat, y: CGFloat) {
        guard isWebReady else {
            enqueueOrOpenURLs(urls)
            return
        }
        let items = urls.prefix(2).compactMap { encodeFileItem(url: $0) }
        guard !items.isEmpty, let jsonArr = jsonLiteral(for: items) else { return }
        webView.evaluateJavaScript("window.NativeHost.handleNativeDrop(\(x), \(y), \(jsonArr));", completionHandler: nil)
    }

    // MARK: - Native Open & Save Panels
    private func presentOpenPanel(multiple: Bool, targetSide: String?) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = multiple
        panel.allowsOtherFileTypes = true
        if multiple {
            panel.title = "选择要对比的文件"
            panel.message = "可按住 ⌘ 同时选中两个文件（旧版与新版）一键对比，也可先选一个文件"
        } else {
            panel.title = targetSide == "left" ? "选择左侧基准（旧版）文件" : "选择右侧对比（新版）文件"
        }

        panel.beginSheetModal(for: window) { [weak self] resp in
            guard resp == .OK, !panel.urls.isEmpty else { return }
            self?.deliverURLsToWeb(panel.urls, forcedSide: multiple ? nil : targetSide)
        }
    }

    private func presentSaveReportPanel(defaultName: String, htmlContent: String) {
        let panel = NSSavePanel()
        panel.title = "导出独立离线 HTML 对比报告"
        panel.nameFieldStringValue = defaultName
        panel.canCreateDirectories = true
        if let htmlType = UTType(filenameExtension: "html") {
            panel.allowedContentTypes = [htmlType]
        }

        panel.beginSheetModal(for: window) { [weak self] resp in
            guard resp == .OK, let destURL = panel.url else { return }
            do {
                try htmlContent.write(to: destURL, atomically: true, encoding: .utf8)
            } catch {
                self?.presentError("保存对比报告失败: \(error.localizedDescription)")
            }
        }
    }

    private func presentError(_ msg: String) {
        let alert = NSAlert()
        alert.messageText = "操作提示"
        alert.informativeText = msg
        alert.alertStyle = .warning
        if let win = window {
            alert.beginSheetModal(for: win, completionHandler: nil)
        } else {
            alert.runModal()
        }
    }

    // MARK: - WKScriptMessageHandler
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "nativeBridge",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        switch action {
        case "pickFile":
            let side = (body["side"] as? String) ?? "left"
            presentOpenPanel(multiple: false, targetSide: side)
        case "pickBothFiles":
            presentOpenPanel(multiple: true, targetSide: nil)
        case "saveReport":
            let fileName = (body["fileName"] as? String) ?? "对比报告.html"
            let content = (body["content"] as? String) ?? ""
            presentSaveReportPanel(defaultName: fileName, htmlContent: content)
        case "requestHistoryList":
            pushHistoryListToWeb()
        case "saveHistoryEntry":
            if let meta = body["meta"] as? [String: Any] {
                let snap = body["snapshot"] as? [String: Any]
                saveHistoryEntry(meta: meta, snapshot: snap)
            }
        case "togglePinHistory":
            if let id = body["id"] as? String {
                let pinned = (body["pinned"] as? Bool) ?? false
                togglePinHistory(id: id, pinned: pinned)
            }
        case "deleteHistoryEntry":
            if let id = body["id"] as? String {
                deleteHistoryEntry(id: id)
            }
        case "clearHistory":
            let keepPinned = (body["keepPinned"] as? Bool) ?? true
            clearHistory(keepPinned: keepPinned)
        case "openHistoryEntry":
            if let id = body["id"] as? String {
                openHistoryById(id)
            }
        case "watchPaths":
            let lp = body["leftPath"] as? String
            let rp = body["rightPath"] as? String
            updateWatchedPaths(leftPath: lp, rightPath: rp)
        case "reloadPaths":
            let lp = body["leftPath"] as? String
            let rp = body["rightPath"] as? String
            handleReloadPaths(leftPath: lp, rightPath: rp)
        case "showUpdatePrompt":
            updater.presentCachedOrCheck()
        default:
            break
        }
    }

    // MARK: - External File Change Detection & Reload Bridge
    private func setupFileWatchFocusObservers() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppOrWindowRegainedFocus),
            name: NSApplication.didBecomeActiveNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppOrWindowRegainedFocus),
            name: NSWindow.didBecomeKeyNotification,
            object: window
        )
    }

    @objc private func handleAppOrWindowRegainedFocus(_ notification: Notification) {
        guard watchedLeftPath != nil || watchedRightPath != nil else { return }
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastFocusProbeTime >= 0.12 else { return }
        lastFocusProbeTime = now
        probeWatchedFiles()
    }

    private func normalizeWatchPath(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else {
            return nil
        }
        return URL(fileURLWithPath: trimmed).path
    }

    private func isExistingRegularFile(_ path: String) -> Bool {
        var isDir: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &isDir) && !isDir.boolValue
    }

    private func statFileSignature(atPath rawPath: String) -> FileSignature? {
        guard !rawPath.isEmpty else { return nil }
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: rawPath) else {
            return nil
        }
        let finalAttrs: [FileAttributeKey: Any]
        if (attrs[.type] as? FileAttributeType) == .typeSymbolicLink {
            let resolvedPath = (rawPath as NSString).resolvingSymlinksInPath
            guard let resolvedAttrs = try? FileManager.default.attributesOfItem(atPath: resolvedPath) else {
                return nil
            }
            finalAttrs = resolvedAttrs
        } else {
            finalAttrs = attrs
        }
        if (finalAttrs[.type] as? FileAttributeType) == .typeDirectory {
            return nil
        }
        guard let modDate = finalAttrs[.modificationDate] as? Date,
              let fileSize = (finalAttrs[.size] as? NSNumber)?.int64Value else {
            return nil
        }
        let mtimeMs = Int64((modDate.timeIntervalSince1970 * 1000.0).rounded())
        return FileSignature(mtimeMs: mtimeMs, size: fileSize)
    }

    private func recordLoadedFileBaseline(path: String, fallbackByteCount: Int64) {
        let sig = statFileSignature(atPath: path)
            ?? FileSignature(mtimeMs: Int64((Date().timeIntervalSince1970 * 1000.0).rounded()), size: fallbackByteCount)
        lastLoadedSignatures[path] = sig
        if watchedLeftPath == path {
            watchedLeftBaseline = sig
            leftZeroSizeStreak = sig.size == 0 ? 1 : 0
            leftZeroLastCheckTime = 0
        }
        if watchedRightPath == path {
            watchedRightBaseline = sig
            rightZeroSizeStreak = sig.size == 0 ? 1 : 0
            rightZeroLastCheckTime = 0
        }
        cancelPendingSettle()
        watchGeneration &+= 1
        lastNotifiedToken = nil
    }

    private func updateWatchedPaths(leftPath rawLeft: String?, rightPath rawRight: String?) {
        let newLeft = normalizeWatchPath(rawLeft)
        let newRight = normalizeWatchPath(rawRight)

        let oldLeft = watchedLeftPath
        let oldRight = watchedRightPath
        let oldLeftBase = watchedLeftBaseline
        let oldRightBase = watchedRightBaseline

        func resolveBaseline(
            for newPath: String?,
            sameSideOldPath: String?,
            sameSideOldBase: FileSignature?,
            oppositeOldPath: String?,
            oppositeOldBase: FileSignature?
        ) -> FileSignature? {
            guard let path = newPath else { return nil }
            if path == sameSideOldPath, let existing = sameSideOldBase {
                return existing
            }
            if path == oppositeOldPath, let swapped = oppositeOldBase {
                return swapped
            }
            if let loaded = lastLoadedSignatures[path] {
                return loaded
            }
            return statFileSignature(atPath: path)
        }

        let nextLeftBase = resolveBaseline(
            for: newLeft,
            sameSideOldPath: oldLeft,
            sameSideOldBase: oldLeftBase,
            oppositeOldPath: oldRight,
            oppositeOldBase: oldRightBase
        )
        let nextRightBase = resolveBaseline(
            for: newRight,
            sameSideOldPath: oldRight,
            sameSideOldBase: oldRightBase,
            oppositeOldPath: oldLeft,
            oppositeOldBase: oldLeftBase
        )

        let pathsChanged = (newLeft != oldLeft) || (newRight != oldRight)
        watchedLeftPath = newLeft
        watchedRightPath = newRight
        watchedLeftBaseline = nextLeftBase
        watchedRightBaseline = nextRightBase

        if pathsChanged {
            leftZeroSizeStreak = (nextLeftBase?.size == 0) ? 1 : 0
            rightZeroSizeStreak = (nextRightBase?.size == 0) ? 1 : 0
            leftZeroLastCheckTime = 0
            rightZeroLastCheckTime = 0
            cancelPendingSettle()
            watchGeneration &+= 1
            lastNotifiedToken = nil
        }

        syncFileWatchTimerState()
    }

    private func handleReloadPaths(leftPath rawLeft: String?, rightPath rawRight: String?) {
        let lp = normalizeWatchPath(rawLeft)
        let rp = normalizeWatchPath(rawRight)

        let hasLeft = (lp != nil) && isExistingRegularFile(lp!)
        let hasRight = (rp != nil) && isExistingRegularFile(rp!)

        if hasLeft && hasRight {
            let urlA = URL(fileURLWithPath: lp!)
            let urlB = URL(fileURLWithPath: rp!)
            guard let itemA = encodeFileItem(url: urlA),
                  let itemB = encodeFileItem(url: urlB),
                  let jsonA = jsonLiteral(for: itemA),
                  let jsonB = jsonLiteral(for: itemB) else { return }
            watchedLeftPath = lp
            watchedRightPath = rp
            watchedLeftBaseline = lastLoadedSignatures[lp!]
            watchedRightBaseline = lastLoadedSignatures[rp!]
            lastNotifiedToken = nil
            syncFileWatchTimerState()
            webView.evaluateJavaScript("window.NativeHost.loadNativePair(\(jsonA), \(jsonB), true);", completionHandler: nil)
        } else if hasLeft {
            let urlA = URL(fileURLWithPath: lp!)
            guard let itemA = encodeFileItem(url: urlA),
                  let jsonA = jsonLiteral(for: itemA) else { return }
            watchedLeftPath = lp
            watchedLeftBaseline = lastLoadedSignatures[lp!]
            lastNotifiedToken = nil
            syncFileWatchTimerState()
            webView.evaluateJavaScript("window.NativeHost.loadNativeItem('left', \(jsonA), true);", completionHandler: nil)
        } else if hasRight {
            let urlB = URL(fileURLWithPath: rp!)
            guard let itemB = encodeFileItem(url: urlB),
                  let jsonB = jsonLiteral(for: itemB) else { return }
            watchedRightPath = rp
            watchedRightBaseline = lastLoadedSignatures[rp!]
            lastNotifiedToken = nil
            syncFileWatchTimerState()
            webView.evaluateJavaScript("window.NativeHost.loadNativeItem('right', \(jsonB), true);", completionHandler: nil)
        } else if lp != nil || rp != nil {
            presentError("无法刷新文件：原路径文件不存在或已被移动。")
        }
    }

    private func syncFileWatchTimerState() {
        let shouldWatch = (watchedLeftPath != nil) || (watchedRightPath != nil)
        if shouldWatch {
            if fileWatchTimer == nil {
                let timer = Timer(timeInterval: 1.2, repeats: true) { [weak self] _ in
                    self?.probeWatchedFiles()
                }
                timer.tolerance = 0.15
                RunLoop.main.add(timer, forMode: .common)
                fileWatchTimer = timer
            }
        } else {
            stopFileWatchTimer()
        }
    }

    private func stopFileWatchTimer() {
        fileWatchTimer?.invalidate()
        fileWatchTimer = nil
        cancelPendingSettle()
    }

    private func cancelPendingSettle() {
        pendingSettleWorkItem?.cancel()
        pendingSettleWorkItem = nil
        isSettleInFlight = false
        inFlightProbeLeft = nil
        inFlightProbeRight = nil
    }

    private func probeSide(
        path: String?,
        baseline: FileSignature?,
        zeroStreak: inout Int,
        zeroLastCheckTime: inout TimeInterval,
        nowUptime: TimeInterval
    ) -> (effectiveSig: FileSignature?, changed: Bool) {
        guard let path = path, !path.isEmpty else {
            zeroStreak = 0
            zeroLastCheckTime = 0
            return (nil, false)
        }
        guard let sig = statFileSignature(atPath: path) else {
            // Ignore transient missing state during atomic delete + rename save
            return (nil, false)
        }
        if sig.size == 0 && sig != baseline {
            if zeroStreak == 0 {
                zeroStreak = 1
                zeroLastCheckTime = nowUptime
                return (nil, false)
            } else if nowUptime - zeroLastCheckTime >= 0.5 {
                zeroStreak += 1
                zeroLastCheckTime = nowUptime
            }
            if zeroStreak < 2 {
                return (nil, false)
            }
            return (sig, true)
        }
        zeroStreak = (sig.size == 0) ? 1 : 0
        zeroLastCheckTime = 0
        return (sig, sig != baseline)
    }

    private func buildRevisionToken(
        leftPath: String?,
        leftSig: FileSignature?,
        rightPath: String?,
        rightSig: FileSignature?
    ) -> String {
        let lPart: String
        if let lp = leftPath, !lp.isEmpty, let sig = leftSig {
            lPart = "\(sig.mtimeMs):\(sig.size)"
        } else {
            lPart = "none"
        }
        let rPart: String
        if let rp = rightPath, !rp.isEmpty, let sig = rightSig {
            rPart = "\(sig.mtimeMs):\(sig.size)"
        } else {
            rPart = "none"
        }
        return "L:\(lPart)|R:\(rPart)"
    }

    private func formatMtimeText(_ mtimeMs: Int64) -> String {
        let date = Date(timeIntervalSince1970: Double(mtimeMs) / 1000.0)
        return mtimeFormatter.string(from: date)
    }

    private func probeWatchedFiles() {
        guard isWebReady else { return }
        guard watchedLeftPath != nil || watchedRightPath != nil else { return }

        let nowUptime = ProcessInfo.processInfo.systemUptime
        let leftRes = probeSide(
            path: watchedLeftPath,
            baseline: watchedLeftBaseline,
            zeroStreak: &leftZeroSizeStreak,
            zeroLastCheckTime: &leftZeroLastCheckTime,
            nowUptime: nowUptime
        )
        let rightRes = probeSide(
            path: watchedRightPath,
            baseline: watchedRightBaseline,
            zeroStreak: &rightZeroSizeStreak,
            zeroLastCheckTime: &rightZeroLastCheckTime,
            nowUptime: nowUptime
        )

        guard leftRes.changed || rightRes.changed else {
            cancelPendingSettle()
            let leftAtBase = (watchedLeftPath == nil) || (leftRes.effectiveSig != nil && leftRes.effectiveSig == watchedLeftBaseline)
            let rightAtBase = (watchedRightPath == nil) || (rightRes.effectiveSig != nil && rightRes.effectiveSig == watchedRightBaseline)
            if leftAtBase && rightAtBase {
                lastNotifiedToken = nil
            }
            return
        }

        let candidateToken = buildRevisionToken(
            leftPath: watchedLeftPath,
            leftSig: leftRes.effectiveSig,
            rightPath: watchedRightPath,
            rightSig: rightRes.effectiveSig
        )
        if candidateToken == lastNotifiedToken {
            return
        }

        if isSettleInFlight && inFlightProbeLeft == leftRes.effectiveSig && inFlightProbeRight == rightRes.effectiveSig {
            return
        }

        scheduleSettleVerification(
            probeLeftSig: leftRes.effectiveSig,
            probeRightSig: rightRes.effectiveSig
        )
    }

    private func scheduleSettleVerification(probeLeftSig: FileSignature?, probeRightSig: FileSignature?) {
        cancelPendingSettle()
        let capturedGen = watchGeneration
        isSettleInFlight = true
        inFlightProbeLeft = probeLeftSig
        inFlightProbeRight = probeRightSig

        let item = DispatchWorkItem { [weak self] in
            self?.completeSettleVerification(
                capturedGen: capturedGen,
                probeLeftSig: probeLeftSig,
                probeRightSig: probeRightSig
            )
        }
        pendingSettleWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: item)
    }

    private func completeSettleVerification(
        capturedGen: UInt64,
        probeLeftSig: FileSignature?,
        probeRightSig: FileSignature?
    ) {
        guard capturedGen == watchGeneration else { return }
        isSettleInFlight = false
        pendingSettleWorkItem = nil

        guard isWebReady else { return }
        guard watchedLeftPath != nil || watchedRightPath != nil else { return }

        let settledLeft: FileSignature? = {
            guard let lp = watchedLeftPath, !lp.isEmpty else { return nil }
            guard let sig = statFileSignature(atPath: lp) else { return nil }
            if sig.size == 0 && sig != watchedLeftBaseline && leftZeroSizeStreak < 2 {
                return nil
            }
            return sig
        }()

        let settledRight: FileSignature? = {
            guard let rp = watchedRightPath, !rp.isEmpty else { return nil }
            guard let sig = statFileSignature(atPath: rp) else { return nil }
            if sig.size == 0 && sig != watchedRightBaseline && rightZeroSizeStreak < 2 {
                return nil
            }
            return sig
        }()

        guard settledLeft == probeLeftSig && settledRight == probeRightSig else {
            let leftStillChanged = (watchedLeftPath != nil) && (settledLeft != nil) && (settledLeft != watchedLeftBaseline)
            let rightStillChanged = (watchedRightPath != nil) && (settledRight != nil) && (settledRight != watchedRightBaseline)
            if leftStillChanged || rightStillChanged {
                scheduleSettleVerification(probeLeftSig: settledLeft, probeRightSig: settledRight)
            }
            return
        }

        let leftChanged = (watchedLeftPath != nil) && (settledLeft != nil) && (settledLeft != watchedLeftBaseline)
        let rightChanged = (watchedRightPath != nil) && (settledRight != nil) && (settledRight != watchedRightBaseline)
        guard leftChanged || rightChanged else { return }

        let revisionToken = buildRevisionToken(
            leftPath: watchedLeftPath,
            leftSig: settledLeft,
            rightPath: watchedRightPath,
            rightSig: settledRight
        )
        guard revisionToken != lastNotifiedToken else { return }
        lastNotifiedToken = revisionToken

        let leftName = watchedLeftPath.map { URL(fileURLWithPath: $0).lastPathComponent } ?? ""
        let rightName = watchedRightPath.map { URL(fileURLWithPath: $0).lastPathComponent } ?? ""
        let leftMtimeText = settledLeft.map { formatMtimeText($0.mtimeMs) } ?? ""
        let rightMtimeText = settledRight.map { formatMtimeText($0.mtimeMs) } ?? ""

        let payload: [String: Any] = [
            "leftChanged": leftChanged,
            "rightChanged": rightChanged,
            "leftName": leftName,
            "rightName": rightName,
            "leftMtimeText": leftMtimeText,
            "rightMtimeText": rightMtimeText,
            "revisionToken": revisionToken
        ]
        guard let jsonStr = jsonLiteral(for: payload) else { return }
        webView.evaluateJavaScript("window.NativeHost && window.NativeHost.notifyFilesChanged(\(jsonStr));", completionHandler: nil)
    }

    // MARK: - WKUIDelegate (Native Alert & Fallback File Input)
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = "提示"
        alert.informativeText = message
        alert.addButton(withTitle: "确定")
        if let win = window {
            alert.beginSheetModal(for: win) { _ in completionHandler() }
        } else {
            alert.runModal()
            completionHandler()
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { resp in
            completionHandler(resp == .OK ? panel.urls : nil)
        }
    }
}

// MARK: - Entry Point
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let controller = AppController()
app.delegate = controller
app.run()
