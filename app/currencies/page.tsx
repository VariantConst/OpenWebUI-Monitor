'use client'

import { useCallback, useEffect, useState } from 'react'
import {
    Alert,
    Button,
    Form,
    Input,
    InputNumber,
    message,
    Space,
    Table,
    Tag,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useTranslation } from 'react-i18next'
import { useCurrency, type Currency } from '@/components/CurrencyProvider'

interface CurrencyFormValues {
    code: string
    name: string
    symbol: string
    usd_rate: number
}

export default function CurrenciesPage() {
    const { t } = useTranslation('common')
    const [form] = Form.useForm<CurrencyFormValues>()
    const [currencies, setCurrencies] = useState<Currency[]>([])
    const [activeCurrency, setActiveCurrency] = useState('')
    const [editingCode, setEditingCode] = useState<string | null>(null)
    const [loading, setLoading] = useState(true)
    const [saving, setSaving] = useState(false)
    const { currency, error: currencyError, refreshCurrency } = useCurrency()

    const getHeaders = useCallback((json = false) => {
        const token = localStorage.getItem('access_token')
        return {
            ...(json ? { 'Content-Type': 'application/json' } : {}),
            Authorization: `Bearer ${token}`,
        }
    }, [])

    const fetchCurrencies = useCallback(async () => {
        const response = await fetch('/api/v1/currencies', {
            headers: getHeaders(),
            cache: 'no-store',
        })
        const data = await response.json()
        if (!response.ok) {
            throw new Error(data.error || t('currencies.loadError'))
        }
        return data
    }, [getHeaders, t])

    useEffect(() => {
        let cancelled = false
        const load = async () => {
            try {
                const data = await fetchCurrencies()
                if (!cancelled) {
                    setCurrencies(data.currencies)
                    setActiveCurrency(data.activeCurrency)
                }
            } catch (error: unknown) {
                message.error(
                    error instanceof Error
                        ? error.message
                        : t('currencies.loadError')
                )
            } finally {
                if (!cancelled) {
                    setLoading(false)
                }
            }
        }

        void load()
        return () => {
            cancelled = true
        }
    }, [fetchCurrencies, t])

    const handleSave = async (values: CurrencyFormValues) => {
        setSaving(true)
        try {
            const response = await fetch(
                editingCode
                    ? `/api/v1/currencies/${encodeURIComponent(editingCode)}`
                    : '/api/v1/currencies',
                {
                    method: editingCode ? 'PUT' : 'POST',
                    headers: getHeaders(true),
                    body: JSON.stringify({
                        ...values,
                        code: values.code.trim().toUpperCase(),
                    }),
                }
            )
            const data = await response.json()
            if (!response.ok) {
                throw new Error(data.error || t('currencies.saveError'))
            }

            message.success(
                editingCode ? t('currencies.updated') : t('currencies.created')
            )
            setEditingCode(null)
            form.resetFields()
            const refreshed = await fetchCurrencies()
            setCurrencies(refreshed.currencies)
            setActiveCurrency(refreshed.activeCurrency)
            await refreshCurrency()
        } catch (error) {
            message.error(
                error instanceof Error
                    ? error.message
                    : t('currencies.saveError')
            )
        } finally {
            setSaving(false)
        }
    }

    const handleActivate = async (code: string) => {
        try {
            const response = await fetch('/api/v1/currencies/active', {
                method: 'PATCH',
                headers: getHeaders(true),
                body: JSON.stringify({ currencyCode: code }),
            })
            const data = await response.json()
            if (!response.ok) {
                throw new Error(data.error || t('currencies.activateError'))
            }

            setActiveCurrency(data.activeCurrency)
            setCurrencies(data.currencies)
            await refreshCurrency()
            message.success(t('currencies.activated', { code }))
            window.location.reload()
        } catch (error) {
            message.error(
                error instanceof Error
                    ? error.message
                    : t('currencies.activateError')
            )
        }
    }

    const columns: ColumnsType<Currency> = [
        { title: t('currencies.code'), dataIndex: 'code', key: 'code' },
        { title: t('currencies.name'), dataIndex: 'name', key: 'name' },
        { title: t('currencies.symbol'), dataIndex: 'symbol', key: 'symbol' },
        {
            title: t('currencies.usdRate'),
            dataIndex: 'usd_rate',
            key: 'usd_rate',
            render: (rate: number, record) =>
                `${Number(rate).toFixed(8)} ${record.code}`,
        },
        {
            title: t('currencies.status'),
            key: 'status',
            render: (_, record) =>
                record.code === activeCurrency ? (
                    <Tag color="blue">{t('currencies.active')}</Tag>
                ) : null,
        },
        {
            title: t('currencies.actions'),
            key: 'actions',
            render: (_, record) => (
                <Space>
                    <Button
                        size="small"
                        disabled={record.code === activeCurrency}
                        onClick={() => handleActivate(record.code)}
                    >
                        {t('currencies.activate')}
                    </Button>
                    <Button
                        size="small"
                        onClick={() => {
                            setEditingCode(record.code)
                            form.setFieldsValue(record)
                        }}
                    >
                        {t('common.edit')}
                    </Button>
                </Space>
            ),
        },
    ]

    return (
        <main className="p-4 pt-20 sm:p-6 sm:pt-24">
            <header className="mb-6">
                <h1 className="text-2xl font-bold text-foreground">
                    {t('currencies.title')}
                </h1>
                <p className="mt-2 text-sm text-muted-foreground">
                    {t('currencies.description')}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                    {t('currencies.current')}: {currency.code} (
                    {currency.symbol})
                </p>
            </header>

            {currencyError && (
                <Alert
                    className="mb-4"
                    type="error"
                    showIcon
                    message={currencyError}
                />
            )}

            <section className="mb-6 rounded-xl border bg-card p-4 shadow-sm sm:p-6">
                <h2 className="mb-4 text-lg font-semibold">
                    {editingCode
                        ? t('currencies.editTitle', { code: editingCode })
                        : t('currencies.addTitle')}
                </h2>
                <Form
                    form={form}
                    layout="vertical"
                    initialValues={{ usd_rate: 1 }}
                    onFinish={handleSave}
                    className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-4"
                >
                    <Form.Item
                        label={t('currencies.code')}
                        name="code"
                        rules={[
                            {
                                required: true,
                                message: t('currencies.codeRequired'),
                            },
                            {
                                pattern: /^[A-Za-z][A-Za-z0-9]{2,9}$/,
                                message: t('currencies.codeInvalid'),
                            },
                        ]}
                    >
                        <Input
                            maxLength={10}
                            disabled={Boolean(editingCode)}
                            placeholder="USD"
                        />
                    </Form.Item>
                    <Form.Item
                        label={t('currencies.name')}
                        name="name"
                        rules={[
                            {
                                required: true,
                                message: t('currencies.nameRequired'),
                            },
                        ]}
                    >
                        <Input maxLength={100} />
                    </Form.Item>
                    <Form.Item
                        label={t('currencies.symbol')}
                        name="symbol"
                        rules={[
                            {
                                required: true,
                                message: t('currencies.symbolRequired'),
                            },
                        ]}
                    >
                        <Input maxLength={10} />
                    </Form.Item>
                    <Form.Item
                        label={t('currencies.usdRate')}
                        name="usd_rate"
                        rules={[
                            {
                                required: true,
                                message: t('currencies.rateRequired'),
                            },
                        ]}
                    >
                        <InputNumber
                            className="w-full"
                            min={0.00000001}
                            max={9_999_999_999}
                            precision={8}
                        />
                    </Form.Item>
                    <Form.Item className="sm:col-span-2 lg:col-span-4">
                        <Space>
                            <Button
                                type="primary"
                                htmlType="submit"
                                loading={saving}
                            >
                                {t('common.save')}
                            </Button>
                            {editingCode && (
                                <Button
                                    onClick={() => {
                                        setEditingCode(null)
                                        form.resetFields()
                                    }}
                                >
                                    {t('common.cancel')}
                                </Button>
                            )}
                        </Space>
                    </Form.Item>
                </Form>
            </section>

            <Table
                columns={columns}
                dataSource={currencies}
                rowKey="code"
                loading={loading}
                pagination={false}
                scroll={{ x: 700 }}
            />
        </main>
    )
}
