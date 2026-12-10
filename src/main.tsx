import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { TipProvider } from './components/Tip'
import { getMonoFont } from './lib/config'
import { installDropGuard } from './lib/dropguard'
import { applyMonoFont } from './lib/monofont'
import './index.css'

installDropGuard()
getMonoFont()
  .then(applyMonoFont)
  .catch(() => {}) // the store unreadable: the default font

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <TipProvider>
      <App />
    </TipProvider>
  </React.StrictMode>,
)
