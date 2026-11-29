import { CmsUserRecordPage } from '@/components/admin/CmsUserRecordPage'

/** The edit of one CMS team member, in the record frame of padrao-paginas-cms section 2 (#1320 lote 7a). */
export default async function LocalizedUserEditPage({
  params,
}: {
  params: Promise<{ userId: string }>
}) {
  const { userId } = await params
  return <CmsUserRecordPage userId={userId} />
}
