/**
 * Old built-in browsers (Android 8 WebView, Chrome < 87) don't know the
 * `inset` shorthand that Tailwind uses for overlays (inset-0 etc.), so popups
 * and full-screen layers ended up in the wrong place. Write the long form too.
 */
const insetFallback = () => ({
  postcssPlugin: 'inset-fallback',
  Declaration: {
    inset: (decl) => {
      const v = decl.value.trim().split(/\s+/)
      const [t, r = t, b = t, l = r] = v
      decl.cloneBefore({ prop: 'top', value: t })
      decl.cloneBefore({ prop: 'right', value: r })
      decl.cloneBefore({ prop: 'bottom', value: b })
      decl.cloneBefore({ prop: 'left', value: l })
    },
  },
})
insetFallback.postcss = true

export default {
  plugins: [
    (await import('tailwindcss')).default,
    insetFallback,
    (await import('autoprefixer')).default,
  ],
}
