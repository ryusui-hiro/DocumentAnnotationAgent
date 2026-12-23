import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const views: Record<string, React.LazyExoticComponent<React.ComponentType>> = {
  assets: React.lazy(() => import('./assets/AssetStudio')),
  'partial-edit': React.lazy(() => import('./assets/PatchStudio')),
  widgets: React.lazy(() => import('./widgets/WidgetStudio')),
  floor: React.lazy(() => import('./floor/FloorPlanner')),
  sketch: React.lazy(() => import('./sketch/RobotSketchStudio')),
  scenarios: React.lazy(() => import('./scenarios/ScenarioLab')),
  observations: React.lazy(() => import('./observations/ObservationBoard')),
  performance: React.lazy(() => import('./performance/PerformanceView')),
  trace: React.lazy(() => import('./trace/TraceDebugger')),
  plotter: React.lazy(() => import('./plotter/PlotterStudio')),
  storyboard: React.lazy(() => import('./storyboard/StoryWorkspace')),
  evaluation: React.lazy(() => import('./evaluation/EvaluationLab')),
};
const View = views[new URLSearchParams(window.location.search).get('view') ?? ''];

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {View ? <React.Suspense><View /></React.Suspense> : <App />}
  </React.StrictMode>,
);
