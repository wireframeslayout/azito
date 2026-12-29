import { RouterProvider } from 'react-router-dom';
import { router } from './router';
import { TokenGate } from './components/TokenGate';
import { PushReconciler } from './components/PushReconciler';
import { GenerationChoiceGate } from './components/system/GenerationChoiceGate';
import ScopeUnknownScreen from './components/system/ScopeUnknownScreen';
import { AuthSelfProvider } from './hooks/useAuthSelf';
import './styles/global.css';

export default function App() {
  return (
    <TokenGate>
      <AuthSelfProvider blockedScreen={ScopeUnknownScreen}>
        <GenerationChoiceGate>
          <PushReconciler />
          <RouterProvider router={router} />
        </GenerationChoiceGate>
      </AuthSelfProvider>
    </TokenGate>
  );
}
