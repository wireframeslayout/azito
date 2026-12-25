import { RouterProvider } from 'react-router-dom';
import { router } from './router';
import { TokenGate } from './components/TokenGate';
import { PushReconciler } from './components/PushReconciler';
import { GenerationChoiceGate } from './components/system/GenerationChoiceGate';
import './styles/global.css';

export default function App() {
  return (
    <TokenGate>
      <GenerationChoiceGate>
        <PushReconciler />
        <RouterProvider router={router} />
      </GenerationChoiceGate>
    </TokenGate>
  );
}
