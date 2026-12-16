import React, { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ExternalLink, Globe, RotateCw } from 'lucide-react';
import { normalizedBrowserURL } from '../utils/browserURL';

export function BrowserPane({ url: savedURL, onNavigate }: { url: string; onNavigate: (url: string) => void }) {
  const [address,setAddress]=useState(savedURL||'');
  const [history,setHistory]=useState<string[]>(()=>{try{return savedURL?[normalizedBrowserURL(savedURL)]:[];}catch{return [];}});
  const [index,setIndex]=useState(history.length?0:-1);
  const [generation,setGeneration]=useState(0);
  const [error,setError]=useState('');
  const frame=useRef<HTMLIFrameElement>(null);
  const url=history[index]||'';
  const go=(value:string)=>{try{const next=normalizedBrowserURL(value);const updated=[...history.slice(0,index+1),next];setHistory(updated);setIndex(updated.length-1);setAddress(next);onNavigate(next);setError('');}catch(e){setError(e instanceof Error?e.message:String(e));}};
  const move=(offset:number)=>{const next=index+offset;if(next>=0&&next<history.length){setIndex(next);setAddress(history[next]);onNavigate(history[next]);}};
  const native=async()=>{try{const next=normalizedBrowserURL(address||url);if(window.takoDesktop?.OpenBrowser)await window.takoDesktop.OpenBrowser(next);else window.open(next,'_blank','noopener,noreferrer');setError('');}catch(e){setError(e instanceof Error?e.message:String(e));}};
  return <section className="browser-pane" aria-label="Browser"><form className="browser-toolbar" onSubmit={(e)=>{e.preventDefault();go(address);}}><button type="button" className="rail-icon-button" aria-label="Back" disabled={index<=0} onClick={()=>move(-1)}><ArrowLeft size={14}/></button><button type="button" className="rail-icon-button" aria-label="Forward" disabled={index>=history.length-1} onClick={()=>move(1)}><ArrowRight size={14}/></button><button type="button" className="rail-icon-button" aria-label="Reload page" disabled={!url} onClick={()=>setGeneration((n)=>n+1)}><RotateCw size={14}/></button><input aria-label="Browser address" placeholder="Search or enter a URL" value={address} onChange={(e)=>setAddress(e.target.value)}/><button type="button" className="rail-icon-button" title="Open in a browser window" aria-label="Open in a browser window" onClick={()=>void native()}><ExternalLink size={14}/></button></form>{error&&<p role="alert" className="rail-error">{error}</p>}{url?<><iframe ref={frame} key={`${url}:${generation}`} src={url} title={url} sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-downloads" referrerPolicy="strict-origin-when-cross-origin"/><div className="browser-embed-note">If this site blocks embedded pages, <button onClick={()=>void native()}>open it in a browser window</button>.</div></>:<div className="rail-empty"><Globe size={32}/><h2>New browser tab</h2><p>Open a project preview or a website.</p></div>}</section>;
}
