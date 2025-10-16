// src/walletSetup.js
import { configureChains, createConfig } from 'wagmi'
import { arbitrum } from 'wagmi/chains'
import { publicProvider } from 'wagmi/providers/public'
import { EthereumClient, w3mProvider, w3mConnectors } from '@web3modal/ethereum'

// 🔑 WalletConnect Cloud project ID
export const projectId = 'da5629d0055a656a8ccdde3375a9bdd8'

// ✅ Supported chains
export const chains = [arbitrum]

// Build wagmi chain providers (no defaultWagmiConfig)
const { publicClient, webSocketPublicClient } = configureChains(chains, [
  w3mProvider({ projectId }),
  publicProvider()
])

// Create wagmi config (wagmi v1 API)
export const wagmiConfig = createConfig({
  autoConnect: true,
  // Use WalletConnect v2
  connectors: w3mConnectors({ projectId, version: 2, chains }),
  publicClient,
  webSocketPublicClient
})

// Create an EthereumClient for the Web3Modal React component
export const ethereumClient = new EthereumClient(wagmiConfig, chains)
