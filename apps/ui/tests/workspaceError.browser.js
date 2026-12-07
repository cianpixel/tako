async page => {
 await page.goto('http://127.0.0.1:5184/tests/fixtures/workspace-error.html');
 await page.getByRole('button',{name:'Resume session'}).click();
 await page.getByRole('alert').getByText('Could not load part of the workspace.').waitFor();
 await page.getByRole('button',{name:'Reload interface'}).waitFor();
 if(await page.evaluate(()=>window.workspaceErrors)!==1)throw new Error('Workspace error must notify the Hub once');
 return 'Failed lazy resume chunk is caught by the real workspace boundary, with visible recovery and a Hub notification.';
}
