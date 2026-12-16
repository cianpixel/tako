import React from 'react';
import { createRoot } from 'react-dom/client';
import { HubApp } from './HubApp';
import './style.css';
import { registerHubWorker } from './serviceWorkerRecovery';

void registerHubWorker();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HubApp />
  </React.StrictMode>,
);
