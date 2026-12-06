File preview regression checks:

```powershell
go test ./internal/api -run 'TestBinaryDetection|TestWorkspaceFileUTF8|TestWorkspaceDiffUTF8'
pnpm --filter @tako/ui dev --host 127.0.0.1 --port 5184
```

With the dev server running, from the repository root:

```powershell
npx --yes --package @playwright/cli playwright-cli -s=file-check open http://127.0.0.1:5184/tests/fixtures/file-preview.html
npx --yes --package @playwright/cli playwright-cli -s=file-check run-code --filename apps/ui/tests/filePreview.browser.js
npx --yes --package @playwright/cli playwright-cli -s=file-check close
```

The browser fixture mounts actual diff/file panes and holds responses pending
while switching between binary, image and text files. It verifies previous-file
metadata is absent during loading, revision/rename changes fetch independently,
and opening a raster image bypasses text classification.

Backend checks cover UTF-8 characters straddling the 8 KiB sampling boundary,
invalid UTF-8, NUL bytes, and actual file/diff endpoint responses.
