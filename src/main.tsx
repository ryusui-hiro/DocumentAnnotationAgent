import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const WidgetStudio = React.lazy(() => import('./widgets/WidgetStudio'));
const widgets = new URLSearchParams(window.location.search).get('view') === 'widgets';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {widgets ? <React.Suspense><WidgetStudio /></React.Suspense> : <App />}
  </React.StrictMode>,
);
