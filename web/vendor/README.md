Copies of xterm.js 6.0.0 (`@xterm/xterm`: lib/xterm.js, css/xterm.css) and `@xterm/addon-unicode11` 0.9.0
(lib/addon-unicode11.js), as published on npm, unchanged. MIT licensed: see LICENSE.xterm. The phone page draws
terminals with them (see stream_live in ../serve.py). To update, replace the files from the npm packages and change
XTERM_VERSION in ../serve.py, which the page's links carry so a phone fetches the new ones.

`mermaid.min.js` is Mermaid 11.17.2 (`mermaid`: dist/mermaid.min.js) as published on npm, unchanged. MIT licensed: see
LICENSE.mermaid. The page draws ```mermaid blocks with it, and `drovr diagram` draws them for the panel in a headless
browser. To update, replace the file and change MERMAID_VERSION in ../serve.py.
