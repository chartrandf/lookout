import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { TipProvider } from './components/Tip'
import { getMonoFont, getMonoSize } from './lib/config'
import { installDropGuard } from './lib/dropguard'
import { applyMonoFont, applyMonoSize } from './lib/monofont'
import './index.css'

installDropGuard()
getMonoFont()
  .then(applyMonoFont)
  .catch(() => {}) // the store unreadable: the default font
getMonoSize()
  .then(applyMonoSize)
  .catch(() => {}) // the store unreadable: the default size

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <TipProvider>
      <App />
    </TipProvider>
  </React.StrictMode>,
)
