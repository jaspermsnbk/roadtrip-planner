import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    title: 'Road Trip Planner',
    loadComponent: () => import('./features/planner/planner-page'),
  },
  {
    path: 'trips',
    title: 'Trips – Road Trip Planner',
    loadComponent: () => import('./features/trips/trips-page'),
  },
  {
    path: 'share',
    title: 'Shared trip – Road Trip Planner',
    loadComponent: () => import('./features/share/share-page'),
  },
  {
    path: 'print',
    title: 'Print – Road Trip Planner',
    loadComponent: () => import('./features/handoff/print-page'),
  },
  { path: '**', redirectTo: '' },
];
