import { useEffect, useState } from 'react'
import App from './App.tsx'
import MerchantApp from './MerchantApp.tsx'

function isMerchantRoute(): boolean {
  const path = window.location.pathname.toLowerCase()
  const hash = window.location.hash.toLowerCase()
  return (
    path === '/merchant' ||
    path.startsWith('/merchant/') ||
    hash === '#/merchant' ||
    hash.startsWith('#/merchant/')
  )
}

export default function RootRouter() {
  const [merchantMode, setMerchantMode] = useState(isMerchantRoute)

  useEffect(() => {
    const sync = () => setMerchantMode(isMerchantRoute())
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener('hashchange', sync)
    }
  }, [])

  return merchantMode ? <MerchantApp /> : <App />
}
