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
    path: 'account',
    title: 'Account – Road Trip Planner',
    loadComponent: () => import('./features/account/account-page'),
  },
  {
    path: 'share',
    title: 'Shared trip – Road Trip Planner',
    loadComponent: () => import('./features/share/share-page'),
  },
  {
    path: 'join',
    title: 'Join a trip – Road Trip Planner',
    loadComponent: () => import('./features/coediting/join-page'),
  },
  {
    path: 'print',
    title: 'Print – Road Trip Planner',
    loadComponent: () => import('./features/handoff/print-page'),
  },
  { path: '**', redirectTo: '' },
];
