import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { AuthProvider } from './auth/AuthProvider';
import { ToastProvider } from './components/ToastProvider';
import './index.css';
import './v11.css';

import { enterDesktop } from './lib/auth-store';

const root=ReactDOM.createRoot(document.getElementById('root')!);
function mount() {
  root.render(
  <React.StrictMode>
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
  </React.StrictMode>,
  );
}

if (location.pathname==='/desktop-entry') {
  root.render(<div className="state">正在核验助手身份和待办…</div>);
  void enterDesktop().then(mount).catch(reason=>{
    root.render(<div className="auth-loading"><div className="state state--error">
      <h2>工艺卡消息助手</h2>
      {reason instanceof Error && reason.message.startsWith('已取消') ? reason.message :
        '无法验证身份，链接可能已失效。请检查连接后从助手重新打开。'}
    </div></div>);
  });
} else mount();
