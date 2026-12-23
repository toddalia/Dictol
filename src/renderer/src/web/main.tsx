import './web.css'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { WebDictionaryApp } from './WebDictionaryApp'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      networkMode: 'always'
    },
    mutations: {
      retry: false,
      networkMode: 'always'
    }
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <WebDictionaryApp />
    </QueryClientProvider>
  </StrictMode>
)
