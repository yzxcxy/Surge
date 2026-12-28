import AppKit
import WebKit

extension AppDelegate: WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if LocalSite.isPage(url) && action.targetFrame?.isMainFrame == true {
            return decisionHandler(.allow)
        }
        if action.shouldPerformDownload && url.absoluteString.hasPrefix("blob:surgenotes://localhost/") {
            return decisionHandler(.download)
        }
        // Note links always open outside the trusted view.
        if action.navigationType == .linkActivated && ["https","http","mailto"].contains(url.scheme) {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for:window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    private func messageBox(_ message:String, cancel:Bool) -> NSAlert {
        let alert = NSAlert()
        alert.messageText = window.title
        alert.informativeText = message
        alert.addButton(withTitle:tr("确定","OK"))
        if cancel { alert.addButton(withTitle:tr("取消","Cancel")).keyEquivalent = "\u{1b}" }
        return alert
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message:String, initiatedByFrame frame:WKFrameInfo,
                 completionHandler:@escaping () -> Void) {
        messageBox(message, cancel:false).beginSheetModal(for:window) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message:String, initiatedByFrame frame:WKFrameInfo,
                 completionHandler:@escaping (Bool) -> Void) {
        messageBox(message, cancel:true).beginSheetModal(for:window) { result in completionHandler(result == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt:String, defaultText:String?,
                 initiatedByFrame frame:WKFrameInfo, completionHandler:@escaping (String?) -> Void) {
        let panel = messageBox(prompt, cancel:true)
        let field = NSTextField(string:defaultText ?? "")
        field.frame.size = NSSize(width:330, height:24)
        panel.accessoryView = field
        panel.window.initialFirstResponder = field
        panel.beginSheetModal(for:window) { result in completionHandler(result == .alertFirstButtonReturn ? field.stringValue : nil) }
    }
}
