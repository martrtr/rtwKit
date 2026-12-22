package org.rintawa.app

import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.compose.ui.platform.LocalContext

import android.annotation.SuppressLint
import android.net.Uri
import android.view.ViewGroup.LayoutParams
import android.webkit.*
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier

// Compiled by the distributor. RTW files cannot register native Android code.
internal val webFrontends = listOf(
    Frontend("android/webview", "WebView") { uri, ready, failed -> WebShell(uri, ready, failed) },
    Frontend("android/browser", "Browser", external = true) { uri, ready, failed ->
        val context = LocalContext.current
        LaunchedEffect(uri) {
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, uri))
                ready()
            } catch (_: ActivityNotFoundException) {
                failed("No system browser found")
            }
        }
    }
)

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun WebShell(endpoint: Uri, ready: () -> Unit, failure: (String) -> Unit) {
    var callback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { files ->
        val selected = files.filter { it.scheme == "content" }
        callback?.onReceiveValue(if (selected.isEmpty()) null else selected.toTypedArray())
        callback = null
    }
    key(endpoint) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { context ->
                WebView(context).apply {
                    layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.setSupportMultipleWindows(false)
                    webViewClient = object : WebViewClient() {
                        override fun onPageCommitVisible(view: WebView, url: String) {
                            ready()
                        }
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                            val target = request.url
                            return request.isForMainFrame && (target.scheme != endpoint.scheme || target.authority != endpoint.authority)
                        }
                        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                            if (request.isForMainFrame) failure("Web UI unavailable: ${error.description}")
                        }
                        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                            failure("WebView stopped. Reopen the interface.")
                            return true
                        }
                    }
                    webChromeClient = object : WebChromeClient() {
                        override fun onShowFileChooser(view: WebView, result: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                            if (callback != null) return false
                            callback = result
                            picker.launch(arrayOf("*/*"))
                            return true
                        }
                    }
                    loadUrl(endpoint.toString())
                }
            },
            onRelease = { view ->
                callback?.onReceiveValue(null)
                callback = null
                view.destroy()
            }
        )
    }
}
