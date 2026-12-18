'use client'

/**
 * The link, the phone, the WhatsApp and the code an offer publishes to be redeemed, shown to the curator before the offer
 * reaches the public (parecer do #1610): a link or a number of a third party is what a scam would swap. The link is a
 * plain `https` address in sight, opened with no referrer; the numbers are read as typed, with the shortcut that opens
 * the WhatsApp of the owner for the curator to check.
 */

import { useTranslations } from 'next-intl'
import { ExternalLink, Link2, MessageCircle, Phone, Ticket } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SECONDARY_ACTION } from '@/components/ui/page-shell'
import { whatsappHref, type OfferContact as Contact } from '@/lib/tips/tips'

export function OfferContact({ contact, className }: { contact: Contact; className?: string }) {
  const t = useTranslations('Pages.Tips')
  const wa = contact.whatsapp ? whatsappHref(contact.whatsapp) : null
  if (!contact.code && !contact.link && !contact.phone && !contact.whatsapp) return null
  return (
    <dl className={cn('grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-sm', className)} aria-label={t('review.offerContact.title')}>
      {contact.link && (
        <>
          <dt className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-400"><Link2 size={12} aria-hidden /> {t('review.offerContact.link')}</dt>
          <dd>
            <a href={contact.link} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 break-all text-tuggi-blue underline">
              {contact.link} <ExternalLink size={12} aria-hidden />
              <span className="sr-only">{t('review.event.openLink')}</span>
            </a>
          </dd>
        </>
      )}
      {contact.phone && (
        <>
          <dt className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-400"><Phone size={12} aria-hidden /> {t('review.offerContact.phone')}</dt>
          <dd className="font-bold tabular-nums">{contact.phone}</dd>
        </>
      )}
      {contact.whatsapp && (
        <>
          <dt className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-400"><MessageCircle size={12} aria-hidden /> {t('review.offerContact.whatsapp')}</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <span className="font-bold tabular-nums">{contact.whatsapp}</span>
            {wa && (
              <a href={wa} target="_blank" rel="noopener noreferrer" className={cn(SECONDARY_ACTION, 'inline-flex items-center gap-1 !py-1 text-xs')}>
                {t('review.event.checkWhatsapp')} <ExternalLink size={12} aria-hidden />
              </a>
            )}
          </dd>
        </>
      )}
      {contact.code && (
        <>
          <dt className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-400"><Ticket size={12} aria-hidden /> {t('review.offerContact.code')}</dt>
          <dd className="font-mono font-bold">{contact.code}</dd>
        </>
      )}
    </dl>
  )
}
