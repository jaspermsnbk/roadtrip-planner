import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { createAppConfig } from './app/app.config';
import { loadRuntimeConfig } from './app/config/runtime-config';
import { dropSignInMarker } from './app/features/account/session';

// Before the router reads the address.
dropSignInMarker(window);

loadRuntimeConfig(document.baseURI)
  .then((config) => bootstrapApplication(App, createAppConfig(config)))
  .catch((err) => console.error(err));
