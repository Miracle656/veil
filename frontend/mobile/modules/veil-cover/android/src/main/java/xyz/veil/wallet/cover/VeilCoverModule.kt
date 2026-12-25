package xyz.veil.wallet.cover

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowInsetsController
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView
import java.util.Collections
import java.util.WeakHashMap

/** The covers that are on the screen: one, as a rule. */
private val covers: MutableSet<VeilCoverView> = Collections.newSetFromMap(WeakHashMap())

private const val ASIDE = 20_000f

/** Holds a picture drawn by React, and shows it only when the app is left. */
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
  private val letGo = Runnable { if (!away) show(false) }

  private fun show(up: Boolean) {
    for (cover in covers.toList()) {
      cover.hold(up)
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

    Constant("keepsHidden") { true }

    Function("phoneAsks") { asks: Boolean ->
      asking = asks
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
  }
}
