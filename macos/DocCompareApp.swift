import AppKit
import WebKit
import UniformTypeIdentifiers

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
    var window: NSWindow!
    var webView: DropAwareWebView!
    private var isWebReady = false
    private var pendingOpenURLs: [URL] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        setupMainWindow()
        loadBundledWebUI()

        // Also support passing 1 or 2 file paths when invoked directly via binary args
        let cliArgs = Array(CommandLine.arguments.dropFirst()).filter { !$0.hasPrefix("-") }
        if !cliArgs.isEmpty {
            let urls = cliArgs.map { URL(fileURLWithPath: ($0 as NSString).expandingTildeInPath) }
                .filter { FileManager.default.fileExists(atPath: $0.path) }
            if !urls.isEmpty {
                enqueueOrOpenURLs(urls)
            }
        }

        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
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
        fileMenu.addItem(.separator())
        let swapItem = fileMenu.addItem(withTitle: "交换左右两侧文件", action: #selector(menuSwapSides), keyEquivalent: "s")
        swapItem.keyEquivalentModifierMask = [.command, .shift]
        let pasteCompareItem = fileMenu.addItem(withTitle: "粘贴文本直接对比...", action: #selector(menuPasteCompare), keyEquivalent: "v")
        pasteCompareItem.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: "导出 HTML 对比报告...", action: #selector(menuExportReport), keyEquivalent: "s")
        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")

        // 3. Edit Menu (essential for Cmd+C / Cmd+V / Cmd+A / Cmd+Z in WKWebView!)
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
        editMenu.addItem(withTitle: "搜索过滤内容...", action: #selector(menuFocusSearch), keyEquivalent: "f")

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
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "上一处差异", action: #selector(menuPrevDiff), keyEquivalent: "[")
        viewMenu.addItem(withTitle: "下一处差异", action: #selector(menuNextDiff), keyEquivalent: "]")
        viewMenu.addItem(.separator())
        viewMenu.addItem(withTitle: "放大界面", action: #selector(menuZoomIn), keyEquivalent: "+")
        viewMenu.addItem(withTitle: "缩小界面", action: #selector(menuZoomOut), keyEquivalent: "-")
        viewMenu.addItem(withTitle: "实际大小", action: #selector(menuZoomReset), keyEquivalent: "0")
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

    // MARK: - Menu Actions
    @objc private func showAbout() {
        let alert = NSAlert()
        alert.messageText = "DocCompare v1.0"
        alert.informativeText = "多格式智能文档与多行表格对比软件\n支持 Excel (.xlsx/.csv/.tsv)、Word (.docx)、Markdown (.md)、JSON 及代码文本。\n100% 本地离线运行，数据不出本机。"
        alert.alertStyle = .informational
        alert.runModal()
    }

    @objc private func menuPickBoth() { presentOpenPanel(multiple: true, targetSide: nil) }
    @objc private func menuPickLeft() { presentOpenPanel(multiple: false, targetSide: "left") }
    @objc private func menuPickRight() { presentOpenPanel(multiple: false, targetSide: "right") }
    @objc private func menuSwapSides() { sendMenuCmd("swap") }
    @objc private func menuPasteCompare() { sendMenuCmd("pasteModal") }
    @objc private func menuExportReport() { sendMenuCmd("exportReport") }
    @objc private func menuFocusSearch() { sendMenuCmd("focusSearch") }
    @objc private func menuLayoutSplit() { sendMenuCmd("layoutSplit") }
    @objc private func menuLayoutUnified() { sendMenuCmd("layoutUnified") }
    @objc private func menuToggleWrap() { sendMenuCmd("toggleWrap") }
    @objc private func menuToggleOnlyDiff() { sendMenuCmd("toggleOnlyDiff") }
    @objc private func menuToggleHideSameCols() { sendMenuCmd("toggleHideSameCols") }
    @objc private func menuPrevDiff() { sendMenuCmd("prevDiff") }
    @objc private func menuNextDiff() { sendMenuCmd("nextDiff") }
    @objc private func menuToggleTheme() { sendMenuCmd("toggleTheme") }

    @objc private func menuZoomIn() { webView.pageZoom = min(2.5, webView.pageZoom + 0.1) }
    @objc private func menuZoomOut() { webView.pageZoom = max(0.6, webView.pageZoom - 0.1) }
    @objc private func menuZoomReset() { webView.pageZoom = 1.0 }

    private func sendMenuCmd(_ cmd: String) {
        webView.evaluateJavaScript("window.NativeHost && window.NativeHost.menuCommand('\(cmd)');", completionHandler: nil)
    }

    // MARK: - File Serialization & Delivery to JS
    private func encodeFileItem(url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url) else {
            presentError("无法读取文件: \(url.path)")
            return nil
        }
        return [
            "fileName": url.lastPathComponent,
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
            webView.evaluateJavaScript("window.NativeHost.loadNativePair(\(jsonA), \(jsonB));", completionHandler: nil)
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
        default:
            break
        }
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
