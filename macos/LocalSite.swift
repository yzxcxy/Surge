import AppKit
import WebKit

// A stable origin keeps Web Crypto and IndexedDB across upgrades. No HTTP
// server, temporary port, file:// access or remote page gets the native bridge.
final class LocalSite: NSObject, WKURLSchemeHandler {
    static let home = URL(string: "surgenotes://localhost/index.html")!
    private let folder = Bundle.main.resourceURL!.appendingPathComponent("Site")
    static func isPage(_ url: URL?) -> Bool {
        guard let url, url.scheme == home.scheme, url.host == home.host,
              url.port == nil, url.user == nil, url.password == nil else { return false }
        return url.path == home.path && url.query == nil
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let types = ["mjs": "text/javascript", "css": "text/css", "html": "text/html", "png": "image/png",
                     "webmanifest": "application/manifest+json"]
        guard let url = task.request.url, url.host == Self.home.host, url.port == nil, url.query == nil,
              url.path == "/" + url.lastPathComponent, !url.lastPathComponent.hasPrefix("."),
              let type = types[url.pathExtension], url.pathExtension != "html" || Self.isPage(url),
              let data = try? Data(contentsOf: folder.appendingPathComponent(url.lastPathComponent)) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        var headers = ["Content-Type": type + (type == "image/png" ? "" : "; charset=utf-8"),
                       "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"]
        if type == "text/html" {
            headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src blob: data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'"
        }
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
