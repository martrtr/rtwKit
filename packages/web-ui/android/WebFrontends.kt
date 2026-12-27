package org.rintawa.app

import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.compose.ui.platform.LocalContext

import android.annotation.SuppressLint
import android.net.Uri
import android.view.ViewGroup.LayoutParams
import android.webkit.*
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.activity.result.PickVisualMediaRequest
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
    fun deliver(files: List<Uri>) {
        val selected = files.filter { it.scheme == "content" }
        val result = callback
        callback = null
        result?.onReceiveValue(if (selected.isEmpty()) null else selected.toTypedArray())
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) { deliver(it) }
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { deliver(listOfNotNull(it)) }
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { deliver(it) }
    val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { deliver(listOfNotNull(it)) }
    var web by remember { mutableStateOf<WebView?>(null) }
    val dispatcher = LocalOnBackPressedDispatcherOwner.current!!.onBackPressedDispatcher
    DisposableEffect(dispatcher, endpoint) {
        val handler = object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val target = web ?: return
                target.evaluateJavascript("window.dispatchEvent(new Event('rtw-back',{cancelable:true}))") { unhandled ->
                    if (web === target && unhandled != "false") {
                        isEnabled = false
                        try { dispatcher.onBackPressed() } finally { isEnabled = true }
                    }
                }
            }
        }
        dispatcher.addCallback(handler)
        onDispose { handler.remove() }
    }
    key(endpoint) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { context ->
                WebView(context).apply {
                    layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT)
                    web = this
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.setSupportMultipleWindows(false)
                    webViewClient = object : WebViewClient() {
                        override fun onPageFinished(view: WebView, url: String) {
                            val page = Uri.parse(url)
                            if (page.scheme != endpoint.scheme || page.authority != endpoint.authority) return
                            if (android.os.Build.VERSION.SDK_INT >= 31) {
                                val colors = listOf(android.R.color.system_accent1_500, android.R.color.system_accent2_500,
                                    android.R.color.system_accent3_500, android.R.color.system_neutral1_500,
                                    android.R.color.system_neutral2_500).map { "#%06x".format(context.getColor(it) and 0xffffff) }
                                view.evaluateJavascript("window.rtwPalette=" + org.json.JSONArray(colors) +
                                    ";window.dispatchEvent(new Event('rtw-palette'))", null)
                            }
                        }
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
                            val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
                            val many = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                            val images = types.isNotEmpty() && types.all { it.startsWith("image/") }
                            try {
                                if (images) {
                                    val type = if (types.size == 1 && types.first() != "image/*")
                                        ActivityResultContracts.PickVisualMedia.SingleMimeType(types.first())
                                    else ActivityResultContracts.PickVisualMedia.ImageOnly
                                    val request = PickVisualMediaRequest(type)
                                    if (many) photos.launch(request) else photo.launch(request)
                                } else {
                                    val mime = types.filter { '/' in it }.ifEmpty { listOf("*/*") }.toTypedArray()
                                    if (many) files.launch(mime) else file.launch(mime)
                                }
                            } catch (_: ActivityNotFoundException) {
                                deliver(emptyList())
                            }
                            return true
                        }
                    }
                    loadUrl(endpoint.toString())
                }
            },
            onRelease = { view ->
                if (web === view) web = null
                callback?.onReceiveValue(null)
                callback = null
                view.destroy()
            }
        )
    }
}
