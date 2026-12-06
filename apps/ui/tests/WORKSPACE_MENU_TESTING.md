Workspace context menus follow Orca's sidebar menu policy:

- Both origins operate on the owning workspace.
- Opening from an agent row hides workspace/project deletion and disables its shortcut.
- Primary workspace: disabled Delete Worktree and enabled Remove Project.
- Secondary workspace: Delete Worktree, without Remove Project.
- Tako retains its workspace account submenu. Hand to bot is still a placeholder.

Reference source, under the local Orca checkout:
`src/renderer/src/components/sidebar/workspace-actions/context-menu/WorktreeContextMenuPopup.tsx`
and `WorktreeContextMenuDeleteItems.tsx`.

Start `pnpm --filter @tako/ui dev --host 127.0.0.1 --port 5184`, then from the repository root:

```powershell
npx --yes --package @playwright/cli playwright-cli -s=menu-check open http://127.0.0.1:5184/tests/fixtures/workspace-menu.html
npx --yes --package @playwright/cli playwright-cli -s=menu-check run-code --filename apps/ui/tests/workspaceMenu.browser.js
npx --yes --package @playwright/cli playwright-cli -s=menu-check close
```

The fixture uses synthetic projects, workspaces and agents. No real terminal is
stopped and no worktree is deleted. Checks cover menu origin, deletion scope and
confirmation, keyboard access, pinning, sleep/wake, cross-project dismissal, and
desktop/mobile viewport bounds. Screenshots go to `output/playwright/`.

Positioning checks also cover flipping above a click near the bottom, maintaining
28 px bottom clearance, and moving both menu origins with their project-list
anchors during scrolling. The click point is stored relative to the originating
card/agent row, matching Orca's local trigger-point approach.
