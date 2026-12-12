import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'motion/react';
import App from './App.tsx';
import { ThemeProvider } from './theme/ThemeProvider';
import { TooltipProvider } from './components/ui/tooltip';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <ThemeProvider>
      <TooltipProvider delayDuration={180}>
        <App />
      </TooltipProvider>
    </ThemeProvider>
  </MotionConfig>
);
