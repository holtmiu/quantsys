import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ThemeProvider } from './theme/ThemeProvider';
import { TooltipProvider } from './components/ui/tooltip';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <TooltipProvider delayDuration={220}>
      <App />
    </TooltipProvider>
  </ThemeProvider>
);
