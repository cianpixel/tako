import { p2pSession } from '../p2p/p2pSession';

export function canRevealLocalFile(): boolean {
  return !p2pSession.getState().host && !localStorage.getItem('tako_device_token');
}

export function fileManagerRevealLabel(): string {
  return /Mac/.test(navigator.platform) ? 'Reveal in Finder' : /Win/.test(navigator.platform) ? 'Reveal in File Explorer' : 'Open Containing Folder';
}
