import React from 'react';
import { createRoot } from 'react-dom/client';
import { HubApp } from './HubApp';
import './style.css';

if ('serviceWorker' in navigator && window.isSecureContext)
  navigator.serviceWorker.register('/sw.js').catch(() => {});

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HubApp />
  </React.StrictMode>,
);
