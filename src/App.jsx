import React, { useState, useEffect, useRef, useCallback } from 'react';
import Web3 from 'web3';
import './App.css';
import CONTRACT_ABI from './LoveLockNFT_ABI.json';

import { useAccount, useNetwork, useWalletClient } from 'wagmi';
import { useWeb3Modal } from '@web3modal/react';

// --------- Config (Vite .env.local first) ---------
const ENV = (typeof import.meta !== 'undefined' ? import.meta.env : process.env) || {};
const CONTRACT_ADDRESS =
  ENV.VITE_CONTRACT_ADDRESS ??
  ENV.REACT_APP_CONTRACT_ADDRESS ??
  ENV.NEXT_PUBLIC_CONTRACT_ADDRESS ??
  '0x0000000000000000000000000000000000000000';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const PREFERRED_CHAIN_ID = Number(
  ENV.VITE_CHAIN_ID ??
  ENV.REACT_APP_CHAIN_ID ??
  ENV.NEXT_PUBLIC_CHAIN_ID ??
  421614 // Arbitrum Sepolia
);
// Default RPC for read-only
const DEFAULT_RPC =
  PREFERRED_CHAIN_ID === 421614
    ? 'https://sepolia-rollup.arbitrum.io/rpc'
    : 'https://arb1.arbitrum.io/rpc';
const READONLY_RPC_URL =
  ENV.VITE_ARBITRUM_RPC_URL ??
  ENV.REACT_APP_ARBITRUM_RPC_URL ??
  ENV.NEXT_PUBLIC_ARBITRUM_RPC_URL ??
  DEFAULT_RPC;

const START_INDEX = 1000;
const PAGE_SIZE = 20;

// Drag code preserved but disabled
const DRAG_ENABLED = false;

// Visual timings
const GLIDE_FALLBACK_MS = 2100;   // > 2s as a safety net
const ATTACH_DELAY_MS   = 1200;   // visible “click-on” before posting
const OVERLAY_DELAY_MS  = 450;    // show overlay slightly after tx starts

// Optional: show a tiny fee/chain debug line
const SHOW_FEE_DEBUG = true;

function App() {
  /* 🆕 Wallet hooks */
  const { open } = useWeb3Modal();
  const { address, isConnected } = useAccount();
  const { chain } = useNetwork();
  const walletClient = useWalletClient();

  // Wallet (write) provider
  const [web3, setWeb3] = useState(null);
  const [contract, setContract] = useState(null);
  const [account, setAccount] = useState('');

  // Read-only provider
  const [readWeb3, setReadWeb3] = useState(null);
  const [readContract, setReadContract] = useState(null);

  // Form / UI state
  const [recipientAddress, setRecipientAddress] = useState('');
  const [loveMessage, setLoveMessage] = useState('');
  const [searchIndex, setSearchIndex] = useState('');
  const [searchResult, setSearchResult] = useState(null);
  const [messages, setMessages] = useState([]);
  const [errors, setErrors] = useState({});
  const [requiredFee, setRequiredFee] = useState('0');

  // UX state
  const [loading, setLoading] = useState(false);
  const [showLoadingOverlay, setShowLoadingOverlay] = useState(false);
  const [showSuccessBanner, setShowSuccessBanner] = useState(false);
  const [successData, setSuccessData] = useState({});

  // Drag state (kept, but off)
  const [isDragging, setIsDragging] = useState(false);
  const [dragPosition, setDragPosition] = useState({ x: 0, y: 0 });
  const [lockPlaced, setLockPlaced] = useState(false);
  const [canDrag, setCanDrag] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);

  // Glide + attach pulse
  const [isGliding, setIsGliding] = useState(false);
  const [attachedPulse, setAttachedPulse] = useState(false);

  // ✨ Sparkle (JSX-only, inline transitions; no CSS file changes)
  const [showSparkle, setShowSparkle] = useState(false);
  const [sparklePhase, setSparklePhase] = useState(0); // 0 -> initial, 1 -> transitioned

  // Refs
  const draggableLockRef = useRef(null);
  const railingRef = useRef(null);
  const railBarRef = useRef(null);

  // Timers
  const glideTimeoutRef = useRef(null);
  const attachDelayRef = useRef(null);
  const overlayDelayRef = useRef(null);
  const sparkleTimerRef = useRef(null);
  const sparkleKickRef = useRef(null);

  // Fee debug
  const [chainDebug, setChainDebug] = useState({ chainId: null, gasPrice: null });

  // --------- Validation & helpers ---------
  const isValidAddress = useCallback((address) => {
    if (!address || typeof address !== 'string') return false;
    const clean = address.trim();
    try {
      if (Web3.utils && Web3.utils.isAddress(clean)) return true;
    } catch (_) {}
    return /^0x[a-fA-F0-9]{40}$/.test(clean);
  }, []);

  const step1Complete = Boolean(account);
  const step2Complete = Boolean(
    step1Complete &&
    recipientAddress &&
    isValidAddress(recipientAddress) &&
    recipientAddress.toLowerCase() !== account?.toLowerCase()
  );
  const step3Complete = Boolean(
    step2Complete &&
    loveMessage?.trim() &&
    loveMessage.length <= 100
  );

  const isRecipientValid =
    step1Complete &&
    !!recipientAddress &&
    isValidAddress(recipientAddress) &&
    recipientAddress?.toLowerCase() !== account?.toLowerCase();

  useEffect(() => {
    if (step1Complete && step2Complete && step3Complete) {
      setCanDrag(true);
      setShowPrompt(true);
    } else {
      setCanDrag(false);
      setShowPrompt(false);
    }
  }, [step1Complete, step2Complete, step3Complete]);

  const showError = useCallback((field, message) => {
    setErrors((prev) => ({ ...prev, [field]: message }));
  }, []);
  const hideError = useCallback((field) => {
    setErrors((prev) => ({ ...prev, [field]: '' }));
  }, []);
  const formatAddress = useCallback((addr) => {
    return addr ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : '';
  }, []);

  // --------- Read-only init (restored) ---------
  useEffect(() => {
    try {
      const httpProvider = new Web3.providers.HttpProvider(READONLY_RPC_URL, { keepAlive: true });
      const w3 = new Web3(httpProvider);
      setReadWeb3(w3);
      if (CONTRACT_ADDRESS !== ZERO_ADDRESS) {
        const c = new w3.eth.Contract(CONTRACT_ABI, CONTRACT_ADDRESS);
        setReadContract(c);
      }
    } catch (e) {
      console.warn('readonly init failed', e);
    }
  }, []);

  /* 🆕 Sync wagmi account into your existing state */
  useEffect(() => {
    if (address && address !== account) setAccount(address);
  }, [address]); // eslint-disable-line react-hooks/exhaustive-deps

  // --------- Wallet connect + chain guard ---------
  const getCurrentChainId = async () => {
    // Prefer wagmi walletClient provider if available, else window.ethereum
    const eth =
      walletClient?.data
        ? {
            request: ({ method, params }) =>
              walletClient.data.transport.request({ method, params })
          }
        : window.ethereum;
    if (!eth?.request) throw new Error('No wallet provider available');
    const hex = await eth.request({ method: 'eth_chainId' });
    return parseInt(hex, 16);
  };

  const ensureCorrectNetwork = async () => {
    const targetHex = '0x' + PREFERRED_CHAIN_ID.toString(16);
    const eth =
      walletClient?.data
        ? {
            request: ({ method, params }) =>
              walletClient.data.transport.request({ method, params })
          }
        : window.ethereum;
    if (!eth?.request) {
      showError('wallet', 'No wallet connected');
      return false;
    }
    try {
      const current = await getCurrentChainId();
      if (current === PREFERRED_CHAIN_ID) return true;
      await eth.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: targetHex }],
      });
           return true;
    } catch (switchErr) {
      try {
        await eth.request({
          method: 'wallet_addEthereumChain',
          params: [{
            chainId: targetHex,
            chainName: PREFERRED_CHAIN_ID === 421614 ? 'Arbitrum Sepolia' :
                       (PREFERRED_CHAIN_ID === 42161 ? 'Arbitrum One' : `Chain ${PREFERRED_CHAIN_ID}`),
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: [READONLY_RPC_URL],
            blockExplorerUrls: [PREFERRED_CHAIN_ID === 421614 ? 'https://sepolia.arbiscan.io' : 'https://arbiscan.io'],
          }],
        });
        return true;
      } catch (addErr) {
        console.error('add chain failed', addErr);
        showError('wallet', 'Please switch your wallet to the correct network (Arbitrum Sepolia).');
        return false;
      }
    }
  };

  /* 🆕 Web3Modal-powered connect using EIP-1193 shim */
  const connectWallet = async () => {
    let result = null;
    try {
      setLoading(true);
      // Open the universal wallet modal (MetaMask, Coinbase, WalletConnect, etc.)
      await open();

      // Build an EIP-1193 provider from wagmi's walletClient (or fallback to injected)
      const eth =
        walletClient?.data
          ? {
              request: ({ method, params }) =>
                walletClient.data.transport.request({ method, params })
            }
          : window.ethereum;

      if (!eth) throw new Error('No wallet provider after connection');

      const ok = await ensureCorrectNetwork();
      if (!ok) throw new Error('Wrong network');

      if (CONTRACT_ADDRESS === ZERO_ADDRESS) {
        throw new Error('Contract address not configured. Set VITE_CONTRACT_ADDRESS in .env.local');
      }

      // Initialize Web3 + Contract using the connected provider (works for WalletConnect too)
      const web3Instance = new Web3(eth, null, {
@@ -267,56 +268,59 @@ function App() {
});

      const contractInstance = new web3Instance.eth.Contract(CONTRACT_ABI, CONTRACT_ADDRESS);

      // Get active account (wagmi already has it, but keep original flow)
      let accounts = [];
      try {
        accounts = await web3Instance.eth.getAccounts();
      } catch (_) {}
      const active = (accounts && accounts[0]) ? accounts[0] : address ?? '';

      setWeb3(web3Instance);
      setContract(contractInstance);
      setAccount(active);
      hideError('wallet');

      try {
        const chainId = await web3Instance.eth.getChainId();
        const gasPrice = await web3Instance.eth.getGasPrice();
        setChainDebug({ chainId, gasPrice });
      } catch (e) {
        setChainDebug({ chainId: null, gasPrice: null });
      }

      await Promise.all([loadFeeInfo(contractInstance, web3Instance), loadLatestMessages(contractInstance)]);

      result = { web3: web3Instance, contract: contractInstance, account: active };
    } catch (err) {
      console.error('connectWallet', err);
      showError('wallet', err.message ?? String(err));
    } finally {
      setLoading(false);
    }
    return result;
  };

  // Keep in sync with wallet changes (best-effort for injected wallets)
  useEffect(() => {
    const eth = window?.ethereum;
    if (!eth?.on) return;
    const onAccountsChanged = (accs) => setAccount(accs?.[0] ?? address ?? '');
    const onChainChanged = () => window.location.reload();
    eth.on('accountsChanged', onAccountsChanged);
    eth.on('chainChanged', onChainChanged);
    return () => {
      try {
        eth.removeListener('accountsChanged', onAccountsChanged);
        eth.removeListener('chainChanged', onChainChanged);
      } catch (_) {}
    };
  }, [address]);

  // --------- Data: fee + latest messages ---------
  const loadFeeInfo = async (cOverride, w3Override) => {
    try {
      const c = cOverride ?? readContract ?? contract;
const w3 = w3Override ?? readWeb3 ?? web3;
if (!c || !w3 || CONTRACT_ADDRESS === ZERO_ADDRESS) return;
const feeWei = await c.methods.getRequiredWei().call();
@@ -353,134 +357,145 @@ setRequiredFee(w3.utils.fromWei(feeWei, 'ether'));
      const page = await c.methods.getMessages(offset, limit).call();
      const valid = (Array.isArray(page) ? page : [])
        .filter((m) => m && m.timestamp && Number(m.timestamp) !== 0)
        .reverse();
      setMessages(valid);
    } catch (err) {
      console.error('loadLatestMessages failed', err);
      setMessages([]);
    }
  };

  useEffect(() => { loadFeeInfo(); }, [readContract]);
  useEffect(() => {
    if (!readContract) return;
    loadLatestMessages();
    const id = setInterval(loadLatestMessages, 30000);
    return () => clearInterval(id);
  }, [readContract]);
  useEffect(() => {
    if (account && contract) loadLatestMessages();
  }, [account, contract]);

  // --------- Post message (transaction) ---------
  const placeLock = async () => {
    try {
      if (!contract || !web3) {
      try { await connectWallet(); } catch (_) {}
      if (!contract || !web3) throw new Error('Connect wallet first');
}
      let activeContract = contract;
      let activeWeb3 = web3;
      let activeAccount = account;

// Show the overlay shortly after click (but we will *always* hide it on hash/receipt/error)
overlayDelayRef.current = window.setTimeout(() => {
  setShowLoadingOverlay(true);
}, OVERLAY_DELAY_MS);

const feeWei = await contract.methods.getRequiredWei().call();
const txParams = { from: account, value: feeWei };

const promi = contract.methods
  .postMessage(account, recipientAddress, loveMessage)
  .send(txParams);

let txHashCaptured = null;

// As soon as we have a tx hash, we treat it as a success for UX
promi.once('transactionHash', (hash) => {
  txHashCaptured = hash;

  // Stop any delayed show, and make sure overlay is OFF (avoid stuck spinner)
  if (overlayDelayRef.current) {
    clearTimeout(overlayDelayRef.current);
    overlayDelayRef.current = null;
  }
  setShowLoadingOverlay(false);

  setLockPlaced(true);
  setShowPrompt(false);
  setSuccessData({
    wallet1: account,
    wallet2: recipientAddress,
    message: loveMessage,
    tokenIndex: null,
    txHash: hash,
  });
  setShowSuccessBanner(true);
});
      if (!activeContract || !activeWeb3 || !activeAccount) {
        try {
          const connection = await connectWallet();
          if (connection) {
            activeContract = connection.contract ?? activeContract;
            activeWeb3 = connection.web3 ?? activeWeb3;
            activeAccount = connection.account ?? activeAccount;
          }
        } catch (_) {}
        if (!activeContract || !activeWeb3 || !activeAccount) throw new Error('Connect wallet first');
      }

// When the receipt arrives, enrich the success info and refresh the list
promi.once('receipt', async (rcpt) => {
  if (overlayDelayRef.current) {
    clearTimeout(overlayDelayRef.current);
    overlayDelayRef.current = null;
  }
  setShowLoadingOverlay(false);

  let tokenIndex = null;
  const evt = rcpt?.events?.LoveLocked;
  if (Array.isArray(evt)) tokenIndex = evt[0]?.returnValues?.index ?? null;
  else if (evt?.returnValues) tokenIndex = evt.returnValues.index ?? null;

  setSuccessData((prev) => ({
    ...prev,
    tokenIndex,
    txHash: rcpt.transactionHash || prev.txHash
  }));
  await loadLatestMessages();

  // auto-hide after a bit
  setTimeout(() => setShowSuccessBanner(false), 12000);
});
      // Show the overlay shortly after click (but we will *always* hide it on hash/receipt/error)
      overlayDelayRef.current = window.setTimeout(() => {
        setShowLoadingOverlay(true);
      }, OVERLAY_DELAY_MS);

// On error, hide overlay and surface a helpful message (unless it was just a timeout after hash)
promi.once('error', (err) => {
  if (overlayDelayRef.current) {
    clearTimeout(overlayDelayRef.current);
    overlayDelayRef.current = null;
  }
  setShowLoadingOverlay(false);

  const msg = String(err?.message || '');
  if (txHashCaptured && msg.includes('was not mined within')) {
    // treat as pending success (we already showed the hash)
    return;
  }
  showError('transaction', msg || 'Transaction failed');
});
      const feeWei = await activeContract.methods.getRequiredWei().call();
      const txParams = { from: activeAccount, value: feeWei };

      const promi = activeContract.methods
        .postMessage(activeAccount, recipientAddress, loveMessage)
        .send(txParams);

      let txHashCaptured = null;

      // As soon as we have a tx hash, we treat it as a success for UX
      promi.once('transactionHash', (hash) => {
        txHashCaptured = hash;

        // Stop any delayed show, and make sure overlay is OFF (avoid stuck spinner)
        if (overlayDelayRef.current) {
          clearTimeout(overlayDelayRef.current);
          overlayDelayRef.current = null;
        }
        setShowLoadingOverlay(false);

        setLockPlaced(true);
        setShowPrompt(false);
        setSuccessData({
          wallet1: activeAccount,
          wallet2: recipientAddress,
          message: loveMessage,
          tokenIndex: null,
          txHash: hash,
        });
        setShowSuccessBanner(true);
      });

      // When the receipt arrives, enrich the success info and refresh the list
      promi.once('receipt', async (rcpt) => {
        if (overlayDelayRef.current) {
          clearTimeout(overlayDelayRef.current);
          overlayDelayRef.current = null;
        }
        setShowLoadingOverlay(false);

        let tokenIndex = null;
        const evt = rcpt?.events?.LoveLocked;
        if (Array.isArray(evt)) tokenIndex = evt[0]?.returnValues?.index ?? null;
        else if (evt?.returnValues) tokenIndex = evt.returnValues.index ?? null;

        setSuccessData((prev) => ({
          ...prev,
          tokenIndex,
          txHash: rcpt.transactionHash || prev.txHash
        }));
        await loadLatestMessages();

        // auto-hide after a bit
        setTimeout(() => setShowSuccessBanner(false), 12000);
      });

      // On error, hide overlay and surface a helpful message (unless it was just a timeout after hash)
      promi.once('error', (err) => {
        if (overlayDelayRef.current) {
          clearTimeout(overlayDelayRef.current);
          overlayDelayRef.current = null;
        }
        setShowLoadingOverlay(false);

        const msg = String(err?.message || '');
        if (txHashCaptured && msg.includes('was not mined within')) {
          // treat as pending success (we already showed the hash)
          return;
        }
        showError('transaction', msg || 'Transaction failed');
      });

// 🔒 Safety: absolute timeout so the overlay cannot get stuck no matter what
setTimeout(() => setShowLoadingOverlay(false), 10000);
      // 🔒 Safety: absolute timeout so the overlay cannot get stuck no matter what
      setTimeout(() => setShowLoadingOverlay(false), 10000);


    } catch (err) {
      console.error('placeLock tx failed', err);
      showError('transaction', err?.message ?? String(err));
      setDragPosition({ x: 0, y: 0 });
    } finally {
      if (overlayDelayRef.current) {
        clearTimeout(overlayDelayRef.current);
        overlayDelayRef.current = null;
      }
      setShowLoadingOverlay(false);
    }
  };

  // --------- Geometry helpers ---------
  const getSceneMetrics = () => {
    const sceneElement = draggableLockRef.current?.closest('.scene');
    if (!sceneElement) return null;
    return sceneElement.getBoundingClientRect();
  };

  const getLockBaseOffset = () => {
    const sceneRect = getSceneMetrics();
    const lockEl = draggableLockRef.current;
    const pinkRect = pinkLock.getBoundingClientRect();
    const lockRect = lockEl.getBoundingClientRect();

    // --- Center-to-center positions ---
    const pinkCenterX = pinkRect.left - sceneRect.left + pinkRect.width / 2;
    const pinkCenterY = pinkRect.top - sceneRect.top + pinkRect.height / 2;
    const lockCenterX = lockRect.left - sceneRect.left + lockRect.width / 2;
    const lockCenterY = lockRect.top - sceneRect.top + lockRect.height / 2;

    // --- Compute diagonal delta with a small horizontal offset ---
    const horizontalOffset = -64; // move a bit to the left (negative = left)
    const deltaX = pinkCenterX - lockCenterX + horizontalOffset;
    const deltaY = pinkCenterY - lockCenterY;

    return { x: dragPosition.x + deltaX, y: dragPosition.y + deltaY };
  };

  // --------- CLICK-TO-GLIDE ---------
  const startAutoGlide = () => {
    if (!canDrag || lockPlaced || isDragging || isGliding) return;

    if (!step1Complete || !step2Complete || !step3Complete) {
      showError('transaction', 'Complete steps before placing lock');
      return;
    }

    if (attachDelayRef.current) { clearTimeout(attachDelayRef.current); attachDelayRef.current = null; }

    const targetTranslate = computePinkLockTarget(); // target the pink lock precisely
    setIsGliding(true);
    setShowPrompt(false);
    setDragPosition(targetTranslate);

    const el = draggableLockRef.current;
    if (!el) {
      // Fallback: still run attach and sparkle
      setAttachedPulse(true);
      setShowSparkle(true);
      setSparklePhase(0);
      sparkleKickRef.current = setTimeout(() => setSparklePhase(1), 10);
      sparkleTimerRef.current = setTimeout(() => setShowSparkle(false), 900);

      attachDelayRef.current = window.setTimeout(() => {
        setAttachedPulse(false);
        if (!lockPlaced) placeLock();
      }, ATTACH_DELAY_MS);
      setIsGliding(false);
      return;
    }

    const onEnd = (e) => {
      if (e.propertyName !== 'transform') return;
      el.removeEventListener('transitionend', onEnd);
      clearTimeout(glideTimeoutRef.current);
      glideTimeoutRef.current = null;

      setAttachedPulse(true);

      setShowSparkle(true);
      setSparklePhase(0);
      sparkleKickRef.current = setTimeout(() => setSparklePhase(1), 10);
      sparkleTimerRef.current = setTimeout(() => setShowSparkle(false), 900);

      attachDelayRef.current = window.setTimeout(() => {
        setAttachedPulse(false);
        if (!lockPlaced) placeLock();
      }, ATTACH_DELAY_MS);
      setIsGliding(false);
    };

    el.addEventListener('transitionend', onEnd);

    // Safety if transitionend doesn't fire
    glideTimeoutRef.current = window.setTimeout(() => {
      try { el.removeEventListener('transitionend', onEnd); } catch (_) {}
      glideTimeoutRef.current = null;

      setAttachedPulse(true);

      setShowSparkle(true);
      setSparklePhase(0);
      sparkleKickRef.current = setTimeout(() => setSparklePhase(1), 10);
      sparkleTimerRef.current = setTimeout(() => setShowSparkle(false), 900);

      attachDelayRef.current = window.setTimeout(() => {
        setAttachedPulse(false);
        if (!lockPlaced) placeLock();
      }, ATTACH_DELAY_MS);
      setIsGliding(false);
    }, GLIDE_FALLBACK_MS);
  };

  useEffect(() => {
    return () => {
      if (glideTimeoutRef.current) { clearTimeout(glideTimeoutRef.current); glideTimeoutRef.current = null; }
      if (overlayDelayRef.current) { clearTimeout(overlayDelayRef.current); overlayDelayRef.current = null; }
      if (attachDelayRef.current) { clearTimeout(attachDelayRef.current); attachDelayRef.current = null; }
      if (sparkleTimerRef.current) { clearTimeout(sparkleTimerRef.current); sparkleTimerRef.current = null; }
      if (sparkleKickRef.current) { clearTimeout(sparkleKickRef.current); sparkleKickRef.current = null; }
    };
  }, []);

  const handleClickToGlide = (e) => {
    e.stopPropagation?.();
    if (canDrag && !lockPlaced && !isGliding) {
      startAutoGlide();
    }
  };

  // --------- Inputs ---------
  const handleRecipientAddressChange = useCallback((e) => {
    const value = e.target.value;
    setRecipientAddress(value);
    if (!value) { hideError('address'); return; }
    if (!isValidAddress(value)) {
      showError('address', 'Invalid Ethereum address');
    } else if (account && value.toLowerCase() === account.toLowerCase()) {
      showError('address', 'Recipient cannot be your own address');
    } else {
      hideError('address');
    }
  }, [account, isValidAddress, showError, hideError]);

  const handleRecipientAddressBlur = useCallback(() => {
    if (recipientAddress && !isValidAddress(recipientAddress)) {
      showError('address', 'Invalid Ethereum address');
    } else if (account && recipientAddress && recipientAddress.toLowerCase() === account.toLowerCase()) {
      showError('address', 'Recipient cannot be your own address');
    } else {
      hideError('address');
    }
  }, [recipientAddress, account, isValidAddress, showError, hideError]);

  const handleLoveMessageChange = useCallback((e) => {
    setLoveMessage(e.target.value);
    hideError('message');
  }, [hideError]);

  const handleSearchIndexChange = useCallback((e) => {
    setSearchIndex(e.target.value);
  }, []);

  // --------- Search ---------
  const searchMessage = useCallback(async () => {
    try {
      if (CONTRACT_ADDRESS === ZERO_ADDRESS) {
        showError('search', 'Contract address not configured.');
        return;
      }
      let c = readContract ?? contract;
      if (!c) {
        const w3 = new Web3(new Web3.providers.HttpProvider(READONLY_RPC_URL, { keepAlive: true }));
        c = new w3.eth.Contract(CONTRACT_ABI, CONTRACT_ADDRESS);
      }
      const idx = Number(searchIndex);
      if (!idx || idx < START_INDEX) {
        showError('search', `Please enter a valid index (>= ${START_INDEX})`);
        return;
      }
      hideError('search');
      const msg = await c.methods.getMessageByIndex(idx).call();
      if (!msg || !msg.timestamp || Number(msg.timestamp) === 0) {
        showError('search', 'Message not found');
        setSearchResult(null);
        return;
      }
      setSearchResult(msg);
    } catch (err) {
      console.error('searchMessage', err);
      showError('search', 'Message not found or error occurred');
      setSearchResult(null);
    }
  }, [readContract, contract, searchIndex, showError, hideError]);

  // --------- JSX ---------
  return (
    <div className="app" onDragStart={(e) => e.preventDefault()}>
      {/* Scene with integrated header */}
      <div className="scene">
        <div className="scene-header">
          <h1 className="scene-title">LoveLock</h1>
          <p className="scene-subtitle">Eternal Love on Blockchain</p>
        </div>

        <div className="sun"></div>
        <div className="cloud cloud1"></div>
        <div className="cloud cloud2"></div>

        <div className="pillar pillar-left"></div>
        <div className="pillar pillar-center"></div>
        <div className="pillar pillar-right"></div>

        <div className="bridge">
          <div className="bridge-deck"></div>

          <div className="railing" ref={railingRef}>
            {[...Array(10)].map((_, i) => (
              <div key={i} className="rail-post" style={{ left: `${5 + i * 9}%` }}></div>
            ))}
            <div className="rail-horizontal" ref={railBarRef}></div>

            {[1,2,3,4,5,6,7,8].map((i) => (
              <div key={i} className={`love-lock lock${i}`}></div>
            ))}
          </div>
        </div>

        {/* Interactive Lock */}
        <div
          ref={draggableLockRef}
          className={[
            'draggable-lock',
            !canDrag ? 'disabled' : '',
            isDragging ? 'dragging' : '',
            isGliding ? 'gliding' : '',
            !DRAG_ENABLED ? 'no-drag' : '',
            canDrag && !isGliding && !lockPlaced ? 'pulse' : '',
            attachedPulse ? 'attached-pulse' : ''
          ].join(' ').trim()}
          onClick={handleClickToGlide}
          style={{
            transform: `translate(${dragPosition.x}px, ${dragPosition.y}px)`,
            display: lockPlaced ? 'none' : 'block',
            position: 'absolute'
          }}
          aria-label="Golden lock"
          role="button"
        >
          {/* ✨ Sparkle (child of the lock so it appears exactly at lock location) */}
          {showSparkle && (
            <div
              style={{
                position: 'absolute',
                top: '-14px',
                left: '50%',
                transform: 'translateX(-50%)',
                pointerEvents: 'none'
              }}
            >
              {/* three tiny bursts */}
              <span
                style={{
                  position: 'absolute',
                  fontSize: 18,
                  left: -14,
                  opacity: sparklePhase ? 0 : 1,
                  transform: sparklePhase ? 'translateY(-18px) scale(0.8)' : 'translateY(0) scale(1)',
                  transition: 'opacity 0.6s ease, transform 0.6s ease'
                }}
              >✨</span>
              <span
                style={{
                  position: 'absolute',
                  fontSize: 16,
                  left: 4,
                  opacity: sparklePhase ? 0 : 1,
                  transform: sparklePhase ? 'translateY(-14px) translateX(6px) scale(0.8)' : 'translateY(0) translateX(0) scale(1)',
                  transition: 'opacity 0.6s ease, transform 0.6s ease',
                }}
              >💖</span>
              <span
                style={{
                  position: 'absolute',
                  fontSize: 16,
                  left: -28,
                  opacity: sparklePhase ? 0 : 1,
                  transform: sparklePhase ? 'translateY(-12px) translateX(-6px) scale(0.8)' : 'translateY(0) translateX(0) scale(1)',
                  transition: 'opacity 0.6s ease, transform 0.6s ease',
                }}
              >🌟</span>
            </div>
          )}
        </div>

        {/* Water & reflection */}
        <div className="water">
          <div className="reflection">
            <div className="bridge-reflection"></div>
            <div className="pillar-reflection pillar-reflection-left"></div>
            <div className="pillar-reflection pillar-reflection-center"></div>
            <div className="pillar-reflection pillar-reflection-right"></div>
          </div>
          <div className="ripple ripple1"></div>
          <div className="ripple ripple2"></div>
          <div className="ripple ripple3"></div>
        </div>

        {/* Prompt */}
        {showPrompt && !lockPlaced && (
          <div className="prompt-message">
            Click the golden lock to place it! 🔒💝
          </div>
        )}
      </div>

      {/* Content */}
      <div className="content-container">
        {/* Create form */}
        <div className="form-container">
          <h2 className="section-title">💌 Create Your Love Lock</h2>

          <div className="form-step">
            <div className="step-title">
              <span className={`step-number ${step1Complete ? 'completed' : ''}`}>1</span>
              Connect Your Wallet
            </div>
            {!account ? (
              <button className="connect-wallet-btn" onClick={connectWallet} disabled={loading}>
                {loading ? 'Connecting...' : 'Connect Wallet'}
              </button>
            ) : (
              <div className="wallet-info"><strong>Connected:</strong> {formatAddress(account)}</div>
            )}
            {errors.wallet && <div className="error-message">{errors.wallet}</div>}
          </div>

          <div className="form-step">
            <div className="step-title">
              <span className={`step-number ${step2Complete ? 'completed' : ''}`}>2</span>
              Recipient Address
            </div>
            <div className="input-group">
              <label>Your Recipient's Wallet Address</label>
              <input
                type="text"
                value={recipientAddress}
                onChange={handleRecipientAddressChange}
                onBlur={handleRecipientAddressBlur}
                placeholder="0x..."
                disabled={!account}
                className={isRecipientValid ? 'valid' : ''}
              />
            </div>
            {errors.address && <div className="error-message">{errors.address}</div>}
          </div>

          <div className="form-step">
            <div className="step-title">
              <span className={`step-number ${step3Complete ? 'completed' : ''}`}>3</span>
              Love Message
            </div>
            <div className="input-group">
              <label>Your Love Message (max 100 chars)</label>
              <textarea
                value={loveMessage}
                onChange={handleLoveMessageChange}
                disabled={!step2Complete}
                maxLength={100}
                rows={3}
                placeholder="Write something sweet..."
              />
              <small>{(loveMessage ?? '').length}/100</small>
            </div>
            {errors.message && <div className="error-message">{errors.message}</div>}
          </div>

          <div className="fee-info">
            <strong>Service Fee:</strong> {Number(requiredFee ?? 0).toFixed(6)} ETH (~$0.95)
            {SHOW_FEE_DEBUG && (
              <div style={{ fontSize: 12, color: '#777', marginTop: 6 }}>
                chain: {chainDebug.chainId ?? '—'}
              </div>
            )}
          </div>

          {errors.transaction && <div className="error-message">{errors.transaction}</div>}
        </div>

        {/* Search */}
        <div className="form-container">
          <h2 className="section-title">🔍 Find Your Love Lock</h2>
          <div className="input-group">
            <label>Message Index (Non-fungible token ID)</label>
            <div className="search-input-group">
              <input
                type="number"
                value={searchIndex}
                onChange={handleSearchIndexChange}
                placeholder={`e.g. ${START_INDEX}`}
              />
              <button className="search-btn" onClick={searchMessage}>Search</button>
            </div>
          </div>

          {searchResult && searchResult.timestamp && (
            <div className="search-result">
              <div className="message-card">
                <div className="message-header">
                  <span className="message-index">#{searchResult.index}</span>
                  <span className="message-date">
                    {searchResult.timestamp ? new Date(Number(searchResult.timestamp) * 1000).toLocaleDateString() : ''}
                  </span>
                </div>
                <div className="message-content">{searchResult.message}</div>
                <div className="message-addresses">
                  <div><strong>From:</strong> {formatAddress(searchResult.wallet1)}</div>
                  <div><strong>To:</strong> {formatAddress(searchResult.wallet2)}</div>
                </div>
              </div>
            </div>
          )}
          {errors.search && <div className="error-message">{errors.search}</div>}
        </div>

        {/* Feed */}
        <div className="messages-container">
          <h2 className="section-title">💝 Latest LoveLock Messages</h2>
          <div className="messages-feed">
            {messages.length === 0 ? (
              <div className="loading-messages">No messages yet.</div>
            ) : (
              messages.map((msg) => (
                <div key={`${msg.index}-${msg.timestamp}`} className="message-card">
                  <div className="message-header">
                    <span className="message-index">#{msg.index}</span>
                    <span className="message-date">
                      {msg.timestamp ? new Date(Number(msg.timestamp) * 1000).toLocaleDateString() : ''}
                    </span>
                  </div>
                  <div className="message-content">{msg.message}</div>
                  <div className="message-addresses">
                    <div><strong>From:</strong> {formatAddress(msg.wallet1)}</div>
                    <div><strong>To:</strong> {formatAddress(msg.wallet2)}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Success banner */}
      {showSuccessBanner && (
        <div className="success-banner">
          <div className="success-content">
            <h3>🎉 Love Lock Created!</h3>
            <p>A little love just landed in your wallet. Pass the LoveLock to your person.</p>
            {successData.tokenIndex && <p>Index: #{successData.tokenIndex}</p>}
            {successData.txHash && <p>Tx: {successData.txHash}</p>}
            <button onClick={() => setShowSuccessBanner(false)}>Close</button>
          </div>
        </div>
      )}

      {/* Loading overlay (delayed) */}
      {showLoadingOverlay && (
        <div className="loading-overlay">
          <div className="spinner"></div>
          <p>Waiting for transaction confirmation...</p>
        </div>
      )}
    </div>
  );
}

export default App;
