package xyz.veil.wallet.cover

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewTreeObserver
import android.view.WindowInsetsController
import android.view.inspector.WindowInspector
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import java.util.Collections
import java.util.WeakHashMap

/** The covers that are on the screen: one, as a rule. */
private val covers: MutableSet<VeilCoverView> = Collections.newSetFromMap(WeakHashMap())

/** Told when the window of the app gets the finger's attention or loses it. */
private var onFocusMoved: (() -> Unit)? = null

private const val ASIDE = 20_000f

/** Holds a picture drawn by React, and shows it only when the app is left or something of the phone lies over it. */
class VeilCoverView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  // It waits beside the screen, drawn and ready. To show it is then one number, and it is
  // there in the next frame, in time for the picture Android takes of a left app.
  init {
    translationX = ASIDE
  }

  fun hold(up: Boolean) {
    translationX = if (up) 0f else ASIDE
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    covers.add(this)
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    onFocusMoved?.invoke()
  }

  override fun onDetachedFromWindow() {
    covers.remove(this)
    super.onDetachedFromWindow()
  }
}

class VeilCoverModule : Module() {
  /** A question of the phone that the app asked for lies over it: a passkey. */
  @Volatile private var asking = false
  /** The app is away. Only the main thread writes and reads it. */
  private var away = false
  private val main = Handler(Looper.getMainLooper())
  /** A word from the app can come late, when it has been left again already. */
  private val letGo = Runnable { if (!away && !under) show(false) }

  /**
   * The app is still in front, and something of the phone has the attention: the list of
   * recent apps, the notifications pulled down. Only the main thread writes and reads it.
   */
  private var under = false
  /** The windows of the app that are listened to: its screen, and each sheet over it. */
  private val heard: MutableSet<View> = Collections.newSetFromMap(WeakHashMap())
  private val lookSoon = {
    main.removeCallbacks(look)
    main.postDelayed(look, SETTLED_AFTER_MS)
    Unit
  }
  private val focusMoved = ViewTreeObserver.OnWindowFocusChangeListener { lookSoon() }
  private val look = Runnable { lookWhoHasIt() }

  /** A sheet of the app is a window of its own, so it is asked whether any window of the app has the attention. */
  private fun lookWhoHasIt() {
    // WindowInspector is part of Android 10. The pause shows the cover on every Android.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || away) return
    val windows = WindowInspector.getGlobalWindowViews()
    for (window in windows) {
      if (heard.add(window)) window.viewTreeObserver.addOnWindowFocusChangeListener(focusMoved)
    }
    if (windows.any { it.hasWindowFocus() }) {
      if (!under) return
      under = false
      sendEvent("under", mapOf("is" to false))
      main.removeCallbacks(letGo)
      main.postDelayed(letGo, LET_GO_AFTER_MS)
      return
    }
    // Two apps side by side: somebody reads this one while they type in the other.
    val beside = appContext.currentActivity?.isInMultiWindowMode == true
    if (under || asking || beside || covers.isEmpty()) return
    under = true
    main.removeCallbacks(letGo)
    show(true)
    sendEvent("under", mapOf("is" to true))
  }

  private fun show(up: Boolean) {
    for (cover in covers.toList()) {
      cover.hold(up)
    }
    holdSheets(up)
  }

  /** The sheets that were made invisible here. */
  private val sheets: MutableSet<View> = Collections.newSetFromMap(WeakHashMap())

  /**
   * A sheet is a window of its own. It is held invisible while the cover is up, from here
   * and not from React Native, which draws nothing while the app is paused.
   */
  private fun holdSheets(up: Boolean) {
    if (!up) {
      for (sheet in sheets.toList()) sheet.alpha = 1f
      sheets.clear()
      return
    }
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || covers.isEmpty()) return
    val screen = appContext.currentActivity?.window?.decorView ?: return
    for (window in WindowInspector.getGlobalWindowViews()) {
      if (window === screen || !sheets.add(window)) continue
      window.alpha = 0f
    }
  }

  /** Android's three buttons, dark or white, on the colour of the app and without Android's grey band behind them. */
  private fun colourButtons(dark: Boolean) {
    val window = appContext.currentActivity?.window ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val light = WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
      window.insetsController?.setSystemBarsAppearance(if (dark) light else 0, light)
    }
    // Android 8 to 10 read only this one, and React Native's own bars write it too, so the two agree.
    if (Build.VERSION.SDK_INT in Build.VERSION_CODES.O..Build.VERSION_CODES.Q) {
      @Suppress("DEPRECATION")
      val flag = View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
      @Suppress("DEPRECATION")
      val now = window.decorView.systemUiVisibility
      @Suppress("DEPRECATION")
      window.decorView.systemUiVisibility = if (dark) now or flag else now and flag.inv()
    }
  }

  override fun definition() = ModuleDefinition {
    Name("VeilCover")

    Events("under")

    OnCreate { onFocusMoved = lookSoon }
    OnDestroy {
      if (onFocusMoved === lookSoon) onFocusMoved = null
      main.removeCallbacksAndMessages(null)
    }

    Constant("keepsHidden") { true }

    Function("phoneAsks") { asks: Boolean ->
      asking = asks
      // Once the question is answered, it is asked again who has the attention.
      if (!asks) main.postDelayed(look, ANSWERED_AFTER_MS)
    }

    Function("release") {
      main.post(letGo)
      null
    }

    Function("barButtons") { dark: Boolean ->
      main.post { colourButtons(dark) }
      null
    }

    // The person leaves by their own hand. A little earlier than the pause.
    OnUserLeavesActivity {
      if (!asking) show(true)
    }

    // Activity.onPause, on the main thread: the next frame Android draws has the cover.
    OnActivityEntersBackground {
      main.removeCallbacks(letGo)
      away = true
      under = false
      if (!asking) show(true)
    }

    // The app's own cover takes over from here. Should it not, nobody is kept out.
    OnActivityEntersForeground {
      away = false
      main.removeCallbacks(letGo)
      main.postDelayed(letGo, LET_GO_AFTER_MS)
    }

    View(VeilCoverView::class) {}
  }

  private companion object {
    const val LET_GO_AFTER_MS = 1500L
    /** Between two windows of the app nobody has the attention for a moment. */
    const val SETTLED_AFTER_MS = 120L
    const val ANSWERED_AFTER_MS = 1200L
  }
}
