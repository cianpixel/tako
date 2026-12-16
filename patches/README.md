# xterm image rendering

`xterm-addon-image.patch` is the MIT-licensed Orca patch for the pinned
`@xterm/addon-image@0.10.0-beta.335`, applied through `pnpm-workspace.yaml`.
It includes the shipped CJS/ESM bundles, source changes and addon types.
`xterm-addon-image.source.patch` preserves Orca's source-only patch for review.

Source: `C:/Users/TiMi/Desktop/orca/config/patches/`, copied 2026-12-17.
The original MIT notice is preserved in `ORCA-LICENSE`; bundled xterm notices
remain in the patch. No edits to installed node_modules are needed.

The relevant behavior is retaining transmitted Kitty image data when a CLI
deletes only placements during a prompt redraw. The patch also supports virtual
placements, placeholder cells, proper image-layer repaint and bounded decoders.
Tako does not provide a Kitty file-reader callback: host file-transfer support
is separate from this renderer fix.

Regression: `apps/ui/tests/terminalImages.browser.js` against
`apps/ui/tests/fixtures/terminal-images.html` on the development UI server.
