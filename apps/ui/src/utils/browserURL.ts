export function normalizedBrowserURL(value: string): string {
  const raw=value.trim();
  if(!raw)throw new Error('Enter an HTTP or HTTPS address.');
  if(/^[a-z][a-z\d+.-]*:/i.test(raw)&&!/^https?:\/\//i.test(raw)&&!/^\S+:\d+(?:\/|$)/.test(raw))throw new Error('Enter an HTTP or HTTPS address.');
  const local=/^(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(raw);
  const url=new URL(/^https?:\/\//i.test(raw)?raw:`${local?'http':'https'}://${raw}`);
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password||/^(javascript|data|file):/i.test(raw))throw new Error('Enter an HTTP or HTTPS address.');
  if(['localhost','127.0.0.1'].includes(url.hostname)&&['47821','5173'].includes(url.port))throw new Error('The privileged Tako application cannot be opened inside a browser pane.');
  return url.href;
}
