import { createRoot } from 'react-dom/client';
import { Preview } from './Preview';
import '@rintawa/ui/style.css';
import '../../packages/web-ui/src/style.css';
import '../../packages/world-ui/src/style.css';
import './preview.css';

createRoot(document.getElementById('root')!).render(<Preview />);
