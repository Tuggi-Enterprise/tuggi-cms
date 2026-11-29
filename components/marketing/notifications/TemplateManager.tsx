'use client';

/**
 * Reusable push messages.
 *
 * This screen was 100% English literals inside a CMS translated to three locales — an operator
 * in Spanish read `No templates found` next to a Spanish menu. Every string is `messages/*.json`
 * now, under `Pages.Notifications.templates`.
 *
 * `confirm()` on delete STAYS for the moment, and that is a decision rather than an oversight:
 * unlike the send button, a guard EXISTS here, and replacing it with a dialog is work that
 * competes with the send path having no guard at all. What did change is the failure: a template
 * that fails to save or to delete used to `alert()` a sentence with no cause in it, so the
 * PostgREST message never reached the person who could act on it.
 *
 * Frame (#1320 lote 9): the section bar of `NotificationManager` already names the section, so
 * this panel opens with its description and the main action; the form is a section card with the
 * fields of padrao-paginas-cms §2, and each template a card of §1.
 */

import { useState, useEffect } from 'react';
import { useCmsUser } from '@/lib/hooks/useCmsUser';
import { Button } from '@/components/ui/button';
import { Trash2, Edit, Check, FileEdit, Plus, Layout, MessageSquare, ImageIcon } from 'lucide-react';
import {
  CARD, ERROR_PANEL, FIELD_INPUT, FIELD_LABEL, FIELD_REQUIRED, PRIMARY_ACTION, SAVE_ACTION, SECONDARY_ACTION,
  SECTION_CARD, SECTION_TITLE, SPINNER, STATE_PANEL, TAG,
} from '@/components/ui/page-shell';
import { useTranslations } from 'next-intl';
import { NotificationService, NotificationTemplate } from '@/lib/services/notification-service';
import { cn } from '@/lib/utils';

interface TemplateManagerProps {
  onLoadTemplate: (template: NotificationTemplate) => void;
}

export function TemplateManager({ onLoadTemplate }: TemplateManagerProps) {
  const t = useTranslations('Pages.Notifications.templates');
  const [templates, setTemplates] = useState<NotificationTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newMode, setNewMode] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const { canEdit } = useCmsUser();

  const [formData, setFormData] = useState<Partial<NotificationTemplate>>({
    name: '',
    title: '',
    body: '',
    image_url: '',
  });

  const fetchTemplates = async () => {
    try {
      setLoading(true);
      const data = await NotificationService.getTemplates();
      setTemplates(data);
    } catch (error: any) {
      setBanner(t('load_failed', { error: error?.message || String(error) }));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchTemplates();
  }, []);

  const handleSave = async () => {
    setBanner(null);
    if (!formData.name || !formData.title || !formData.body) {
      setBanner(t('required_fields'));
      return;
    }
    try {
      if (newMode) {
        await NotificationService.createTemplate(formData as any);
      } else if (editingId) {
        await NotificationService.updateTemplate(editingId, formData);
      }
      setNewMode(false);
      setEditingId(null);
      setFormData({ name: '', title: '', body: '', image_url: '' });
      void fetchTemplates();
    } catch (error: any) {
      setBanner(t('save_failed', { error: error?.message || String(error) }));
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm(t('delete_confirm'))) return;
    setBanner(null);
    try {
      await NotificationService.deleteTemplate(id);
      void fetchTemplates();
    } catch (error: any) {
      setBanner(t('delete_failed', { error: error?.message || String(error) }));
    }
  };

  const startEdit = (tpl: NotificationTemplate) => {
    setEditingId(tpl.id);
    setNewMode(false);
    setFormData({
      name: tpl.name,
      title: tpl.title,
      body: tpl.body,
      image_url: tpl.image_url,
      data: tpl.data,
    });
  };

  const required = <span className={FIELD_REQUIRED}> *</span>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-md text-[11px] leading-relaxed text-gray-600 dark:text-gray-400">{t('subtitle')}</p>
        {!newMode && !editingId && canEdit && (
          <button
            type="button"
            className={PRIMARY_ACTION}
            onClick={() => { setNewMode(true); setEditingId(null); setFormData({}); }}
          >
            <Plus className="h-4 w-4" />
            {t('new')}
          </button>
        )}
      </div>

      {banner && (
        <div role="alert" className={ERROR_PANEL}>
          <p className="text-sm text-red-800 dark:text-red-300 break-words">{banner}</p>
        </div>
      )}

      {(newMode || editingId) && (
        <section className={SECTION_CARD}>
          <h3 className={SECTION_TITLE}>
            <FileEdit className="h-4 w-4 text-tuggi-blue" />
            {newMode ? t('create_title') : t('edit_title')}
          </h3>
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="tpl-name" className={FIELD_LABEL}>
                  {t('label_name')}{required}
                </label>
                <input
                  id="tpl-name"
                  aria-required="true"
                  className={FIELD_INPUT}
                  placeholder={t('placeholder_name')}
                  value={formData.name || ''}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="tpl-title" className={FIELD_LABEL}>
                  {t('label_title')}{required}
                </label>
                <input
                  id="tpl-title"
                  aria-required="true"
                  className={FIELD_INPUT}
                  value={formData.title || ''}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label htmlFor="tpl-body" className={FIELD_LABEL}>
                {t('label_body')}{required}
              </label>
              <textarea
                id="tpl-body"
                aria-required="true"
                rows={4}
                className={cn(FIELD_INPUT, 'resize-none')}
                value={formData.body || ''}
                onChange={(e) => setFormData({ ...formData, body: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="tpl-image" className={FIELD_LABEL}>
                {t('label_image')}
              </label>
              <input
                id="tpl-image"
                className={FIELD_INPUT}
                placeholder="https://..."
                value={formData.image_url || ''}
                onChange={(e) => setFormData({ ...formData, image_url: e.target.value })}
              />
            </div>

            <div className="flex flex-wrap justify-end gap-3 border-t border-gray-100 pt-4 dark:border-gray-800">
              <button
                type="button"
                className={SECONDARY_ACTION}
                onClick={() => { setNewMode(false); setEditingId(null); }}
              >
                {t('cancel')}
              </button>
              {canEdit && (
                <button type="button" className={SAVE_ACTION} onClick={handleSave}>
                  <Check className="h-4 w-4" />
                  {t('save')}
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {templates.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {templates.map((tpl) => (
            <article key={tpl.id} className={cn(CARD, 'flex flex-col gap-4 p-5')}>
              <div className="space-y-2">
                <span className={cn(TAG, 'inline-block')}>{t('badge')}</span>
                <h3 className="text-lg font-bold text-gray-900 dark:text-white">{tpl.name}</h3>
              </div>
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-100 dark:border-gray-700 space-y-1">
                <p className="text-sm font-bold text-gray-800 dark:text-gray-200 line-clamp-1 flex items-center gap-1.5">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-gray-500 dark:text-gray-400" />
                  {tpl.title}
                </p>
                <p className="text-xs text-gray-600 dark:text-gray-400 line-clamp-2 leading-relaxed">{tpl.body}</p>
              </div>

              {tpl.image_url && (
                <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-gray-500 dark:text-gray-400">
                  <ImageIcon className="h-3 w-3" />
                  {t('has_image')}
                </div>
              )}

              <div className="mt-auto flex items-center justify-between border-t border-gray-100 pt-3 dark:border-gray-800">
                <Button variant="outline" size="sm" onClick={() => onLoadTemplate(tpl)}>
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  {t('load')}
                </Button>
                <div className="flex gap-1">
                  {canEdit && (
                    <>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 rounded-lg text-gray-500 hover:bg-tuggi-blue/5 hover:text-tuggi-blue dark:text-gray-400"
                        onClick={() => startEdit(tpl)}
                        aria-label={t('edit')}
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 rounded-lg text-gray-500 hover:bg-red-50 hover:text-red-700 dark:text-gray-400 dark:hover:bg-red-900/30 dark:hover:text-red-400"
                        onClick={() => handleDelete(tpl.id)}
                        aria-label={t('delete')}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {templates.length === 0 && !loading && !newMode && (
        <div className={STATE_PANEL}>
          <div className="inline-flex p-4 bg-gray-100 dark:bg-gray-800 rounded-2xl mb-4">
            <Layout className="h-8 w-8 text-gray-500 dark:text-gray-400" />
          </div>
          <h3 className="text-xl font-bold text-gray-900 dark:text-white">{t('empty_title')}</h3>
          <p className="text-gray-500 dark:text-gray-400 max-w-xs mx-auto mt-1">{t('empty_body')}</p>
          {canEdit && (
            <button type="button" className={cn(PRIMARY_ACTION, 'mx-auto mt-6')} onClick={() => setNewMode(true)}>
              <Plus className="h-4 w-4" />
              {t('empty_cta')}
            </button>
          )}
        </div>
      )}

      {loading && templates.length === 0 && (
        <div role="status" aria-label={t('title')} className={cn(STATE_PANEL, 'flex flex-col items-center')}>
          <div className={SPINNER} />
        </div>
      )}
    </div>
  );
}
