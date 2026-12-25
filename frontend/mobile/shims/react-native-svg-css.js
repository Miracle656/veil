/**
 * Stand-in for `react-native-svg/css` (see metro.slim.js). Only
 * `react-native-qrcode-svg` asks for it, to draw a logo from an SVG file in the
 * middle of a code. Veil's codes have no such logo.
 */
export function LocalSvg() {
  return null;
}
