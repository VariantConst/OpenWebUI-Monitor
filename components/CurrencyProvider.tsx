'use client'

import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from 'react'

export interface Currency {
    code: string
    name: string
    symbol: string
    usd_rate: number
}

interface CurrencyContextValue {
    currency: Currency
    error: string | null
    refreshCurrency: () => Promise<void>
    // Reloads currency metadata when a monetary response used a different currency.
    syncCurrency: (currencyCode: string | null | undefined) => void
}

const defaultCurrency: Currency = {
    code: 'CNY',
    name: 'Chinese Yuan',
    symbol: '¥',
    usd_rate: 7.2,
}

const CurrencyContext = createContext<CurrencyContextValue | null>(null)

export function useCurrency() {
    const context = useContext(CurrencyContext)
    if (!context) {
        throw new Error('useCurrency must be used within CurrencyProvider')
    }
    return context
}

export default function CurrencyProvider({
    children,
}: {
    children: React.ReactNode
}) {
    const [currency, setCurrency] = useState(defaultCurrency)
    const [error, setError] = useState<string | null>(null)

    const loadCurrency = useCallback(async (): Promise<Currency> => {
        const token = localStorage.getItem('access_token')
        if (!token) {
            throw new Error('Unauthorized')
        }

        const response = await fetch('/api/v1/currencies', {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
        })
        const data = await response.json()
        if (!response.ok) {
            throw new Error(data.error || 'Failed to load currency settings')
        }

        const activeCurrency = data.currencies.find(
            (item: Currency) => item.code === data.activeCurrency
        )
        if (!activeCurrency) {
            throw new Error('Active currency is not configured')
        }

        return {
            ...activeCurrency,
            usd_rate: Number(activeCurrency.usd_rate),
        }
    }, [])

    const currencyCodeRef = useRef(currency.code)
    const pendingSync = useRef<string | null>(null)

    const refreshCurrency = useCallback(async () => {
        const activeCurrency = await loadCurrency()
        currencyCodeRef.current = activeCurrency.code
        setCurrency(activeCurrency)
        setError(null)
    }, [loadCurrency])

    const syncCurrency = useCallback(
        (currencyCode: string | null | undefined) => {
            if (
                !currencyCode ||
                currencyCode === currencyCodeRef.current ||
                pendingSync.current === currencyCode
            ) {
                return
            }
            pendingSync.current = currencyCode
            refreshCurrency()
                .catch((syncError: unknown) => {
                    console.error(
                        'Failed to refresh currency settings:',
                        syncError
                    )
                })
                .finally(() => {
                    pendingSync.current = null
                })
        },
        [refreshCurrency]
    )

    useEffect(() => {
        let cancelled = false
        const load = async () => {
            try {
                const activeCurrency = await loadCurrency()
                if (!cancelled) {
                    currencyCodeRef.current = activeCurrency.code
                    setCurrency(activeCurrency)
                    setError(null)
                }
            } catch (loadError: unknown) {
                console.error('Failed to load currency settings:', loadError)
                if (!cancelled) {
                    setError(
                        loadError instanceof Error
                            ? loadError.message
                            : 'Failed to load currency settings'
                    )
                }
            }
        }

        void load()
        return () => {
            cancelled = true
        }
    }, [loadCurrency])

    const value = useMemo(
        () => ({ currency, error, refreshCurrency, syncCurrency }),
        [currency, error, refreshCurrency, syncCurrency]
    )

    return (
        <CurrencyContext.Provider value={value}>
            {children}
        </CurrencyContext.Provider>
    )
}
