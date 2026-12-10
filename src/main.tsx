import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { TipProvider } from './components/Tip'
import { installDropGuard } from './lib/dropguard'
import './index.css'

installDropGuard()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <TipProvider>
      <App />
    </TipProvider>
  </React.StrictMode>,
)
