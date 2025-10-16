import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'

// wagmi + Web3Modal wiring
import { WagmiConfig } from 'wagmi'
import { wagmiConfig, ethereumClient, projectId } from './walletSetup.js'
import { Web3Modal } from '@web3modal/react'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <WagmiConfig config={wagmiConfig}>
      <App />
    </WagmiConfig>

    {/* Disable Explorer to avoid listings preload crash while WC Cloud propagates */}
    <Web3Modal
      projectId={projectId}
      ethereumClient={ethereumClient}
      enableExplorer={false}
    />
  </React.StrictMode>
)
