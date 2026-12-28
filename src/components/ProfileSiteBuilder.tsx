'use client';

import { publicProfileCopy } from '@/lib/profile-copy';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/components/I18nProvider';
import { useCallback, useEffect, useEffectEvent, useRef, useState, type MouseEvent } from 'react';
import { DEFAULT_SITE_CONFIG, DEFAULT_SITE_FRAME, SITE_GRAPHIC_FIELD, isSafeSiteContactUrl, isSafeSiteUrl, parseHousePlaylistUrl, orderedSiteSections, moveSiteSection, siteBackgroundImage, siteVideoEmbed, siteHasChanges, profileSiteShareCard, publishSiteSection, sitePreviewAudiences, siteSectionLabels, siteHeroLayouts, sitePrimaryActions, siteThemes, type SiteAction, type SiteConfig, type SiteFrame, type SiteGraphicTarget, type SiteSectionId } from '@/lib/profile-site';
import { FanMailButton } from '@/components/FanMailButton';
import { SiteStarterLayouts } from '@/components/SiteStarterLayouts';
import { SiteMediaSettings } from '@/components/SiteMediaSettings';
import { SiteBackgroundSelect } from '@/components/SiteBackgroundSelect';
import { PublicNavigation } from '@/components/PublicNavigation';
import { CompactProfilePicker } from '@/components/profile/CompactProfilePicker';
import type { OwnerEditTarget } from '@/lib/site-owner-edit';
import { EmbeddedSitePreview } from '@/components/EmbeddedSitePreview';
import './fan-first-landing.css';
import { SiteCreatorCanvas, type SitePreviewContent } from '@/components/SiteCreatorCanvas';
import { checkSiteDraft, type SiteCheck } from '@/lib/site-preflight';
import { formatDate } from '@/lib/format-locale';
import { compressSiteGraphic } from '@/lib/site-background-editor';
import { profileMicrositeThemePalettes } from '@/lib/profile-design';

type OwnerProfile = {
  id: string; slug: string; name: string; type: string; headline: string | null;
  capacity: number | null; roomType: string | null; addressLine1: string | null; city: string | null; stateRegion: string | null; country: string | null; postalCode: string | null; hoursText: string | null;
  bio: string | null; aboutContent: string | null; merchUrl: string | null; merchContent: string | null; heroImage: string | null; avatarImage?: string | null; verificationStatus: string; discoverable: boolean;
};
type OwnerVideo = {
  id: string; title: string; quality: string; status: string; isPublished: boolean;
  durationSecs: number | null; muxPlaybackId: string | null;
};
type SavedSite = { site: SiteConfig; revision: string | null; hasPublished: boolean; canUndo?: boolean; draftDiffers: boolean; draftSavedAt?: string | null; draftHistory?: { id: string; savedAt: string }[] };
type SitePayload = SavedSite & { profile: OwnerProfile; content: SitePreviewContent | null };
type VideoPayload = { videos: OwnerVideo[]; enabled: boolean };

const builderModes = ['automatic', 'appearance', 'advanced', 'goal', 'layouts', 'content', 'share', 'publication', 'videos', 'manage', 'followers'] as const;
type BuilderMode = typeof builderModes[number];
function isBuilderMode(value: string): value is BuilderMode {
  return builderModes.some(mode => mode === value);
}
export function ProfileSiteBuilder({ profileId, profiles, fanMail }: { profileId: string; profiles: { id: string; name: string; type: string }[]; fanMail: { replyEmail: string | null } | null }) {
  const router = useRouter();
  const [viewMode, setViewMode] = useState<'admin' | 'user'>('admin');
  const [builderMode, setBuilderMode] = useState<BuilderMode>('automatic');
  const { t, locale } = useI18n();
  const [site, setSite] = useState<SiteConfig>({ ...DEFAULT_SITE_CONFIG, sections: { ...DEFAULT_SITE_CONFIG.sections } });
  const [saved, setSaved] = useState<SavedSite>({
    site: DEFAULT_SITE_CONFIG, revision: null, hasPublished: false, draftDiffers: false,
  });
  const [previewUrl, setPreviewUrl] = useState('');
  const [audience, setAudience] = useState<typeof sitePreviewAudiences[number]>('visitor');
  const [goal, setGoal] = useState<'release' | 'shows' | 'contact'>('shows');
  const [publishSection, setPublishSection] = useState<SiteSectionId>('shows');
  const [previewWidth, setPreviewWidth] = useState<390 | 1080>(390);
  const [content, setContent] = useState<SitePreviewContent | null>(null);
  const [profile, setProfile] = useState<OwnerProfile | null>(null);
  const [videos, setVideos] = useState<OwnerVideo[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uploadingBackground, setUploadingBackground] = useState<SiteGraphicTarget | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPhase, setUploadPhase] = useState<'idle' | 'preparing' | 'transferring'>('idle');
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const activeUploadIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);
  const [quality, setQuality] = useState<'1080p' | '2160p'>('1080p');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [shareError, setShareError] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  const [autoFailed, setAutoFailed] = useState(false);
  const savingRef = useRef(false);
  const reviewRef = useRef<HTMLElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const editingLocked = busy || uploadingBackground !== null;
  const hasUnsavedChanges = siteHasChanges(site, saved.site);
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedChanges]);

  function confirmLeaving(event: MouseEvent<HTMLAnchorElement>) {
    if (hasUnsavedChanges && !window.confirm(t('pagesHome.discardEdits', 'You have unsaved changes. Switch pages and discard them?'))) event.preventDefault();
  }
  const publicUrl = profile ? `/site/${encodeURIComponent(profile.slug)}` : '';
  const nextScannableShow = profile?.type === 'VENUE' ? content?.events.find(event =>
    event.kind === 'show' && event.isTicketed && new Date(event.startsAt).getTime() >= Date.now()
  ) : undefined;



  const loadVideos = useCallback(async () => {
    const response = await fetch(`/api/site-videos?profileId=${encodeURIComponent(profileId)}`, { cache: 'no-store' });
    const json = await response.json() as VideoPayload & { error?: string };
    if (!response.ok) throw new Error(json.error || 'Could not load video library.');
    setVideos(json.videos);
    setEnabled(json.enabled);
  }, [profileId]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const response = await fetch(`/api/site-builder?profileId=${encodeURIComponent(profileId)}`, { cache: 'no-store' });
        const data = await response.json() as SitePayload & { error?: string };
        if (!response.ok) throw new Error(data.error || 'Site unavailable.');
        if (!active) return;
        setProfile(data.profile);
        setSite(data.site);
        setSaved(data);
        setPreviewUrl('');
        setContent(data.content ?? null);
        await loadVideos();
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Could not load your website.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [profileId, loadVideos]);

  async function copyPublicLink() {
    try {
      const shareUrl = new URL(publicUrl, window.location.origin);
      shareUrl.searchParams.set('via', 'share-card');
      await navigator.clipboard.writeText(shareUrl.href);
      setMessage(t('siteBuilder.linkCopied', 'Website link copied.'));
    } catch {
      setMessage(t('siteBuilder.copyLinkManually', 'Open your website and copy the address from your browser.'));
    }
  }

  function editPreview(target: OwnerEditTarget) {
    if (editingLocked || uploading || builderMode !== 'automatic' || viewMode !== 'admin' || reviewOpen) return;
    const fields: Record<OwnerEditTarget, { mode: BuilderMode; id: string }> = {
      artwork: { mode: 'content', id: 'site-owner-artwork' },
      bio: { mode: 'content', id: 'site-owner-bio' },
      tracks: { mode: 'content', id: 'site-owner-tracks' },
      gallery: { mode: 'content', id: 'site-owner-gallery' },
      externalVideo: { mode: 'content', id: 'site-owner-video-link' },
      videos: { mode: 'videos', id: 'site-owner-video-panel' },
    };
    const field = fields[target];
    setBuilderMode(field.mode);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const element = document.getElementById(field.id);
      element?.focus({ preventScroll: true });
      element?.scrollIntoView({ block: 'center' });
    }));
  }

  function focusSetting(id: string) {
    // Preflight targets belong to a specific panel. Close review and reveal
    // that panel before opening the nested section settings and focusing it.
    const mode: BuilderMode = id === 'ih-builder-site-media' ? 'content'
      : id === 'ih-builder-appearance' || id === 'ih-builder-primary-action' ? 'appearance'
      : 'advanced';
    setBuilderMode(mode); setViewMode('admin'); setPreviewUrl(''); setReviewOpen(false);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const target = document.getElementById(id);
      const details = target?.closest('details');
      if (details) details.open = true;
      (target instanceof HTMLDetailsElement ? target.querySelector('summary') : target)?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center' });
    }));
  }

  async function saveSite(action: SiteAction, openPreview = false, section?: SiteSectionId, versionId?: string, automatic = false) {
    if (!profile || editingLocked || uploading || savingRef.current) return;
    const editsContent = action === 'draft' || action === 'publish' || action === 'publish-section';
    const submittedSite = action === 'publish-section' && section ? publishSiteSection(saved.site, site, section) : site;
    if (editsContent && submittedSite.contactUrl.trim() && !isSafeSiteContactUrl(submittedSite.contactUrl.trim())) {
      setError(t('siteBuilder.invalidSiteContact', 'Use an HTTPS address, a valid email link, or a phone link for Contact us.'));
      return;
    }
    if (editsContent && submittedSite.housePlaylistUrl.trim() && !parseHousePlaylistUrl(submittedSite.housePlaylistUrl)) {
      setError(t('siteBuilder.invalidHousePlaylist', 'Use a Spotify playlist or iHYPE playlist address.'));
      return;
    }
    if (editsContent && submittedSite.links.some(link => !link.label.trim() || !isSafeSiteUrl(link.url.trim()))) {
      setError(t('siteBuilder.invalidExternalLink', 'Give each link a label and a full HTTPS address, or remove the unfinished link.'));
      return;
    }
    if (editsContent && submittedSite.videoLinks.some(link => link.trim() && !siteVideoEmbed(link.trim()))) {
      setError(t('siteBuilder.invalidVideoLink', 'Use a valid HTTPS YouTube or Vimeo video link.'));
      return;
    }
    const previewPath = (revision: string | null) => {
      const query = new URLSearchParams({ preview: 'draft' });
      if (revision) query.set('version', revision);
      return `${publicUrl}?${query}`;
    };
    if (openPreview && !hasUnsavedChanges) {
      setPreviewUrl(previewPath(saved.revision));
      setViewMode('user');
      return;
    }
    savingRef.current = true;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch('/api/site-builder', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId, action, revision: saved.revision, section, versionId, ...(editsContent ? { site: { ...submittedSite, videoLinks: submittedSite.videoLinks.map(link => link.trim()).filter(Boolean) } } : {}) }),
      });
      const json = await response.json() as SavedSite & { error?: string; warning?: string };
      if (!response.ok) throw new Error(json.error || t('siteBuilder.saveSiteFailed', 'Could not save website.'));
      setSaved(json);
      setAutoFailed(false);
      if (action === 'publish') setReviewOpen(false);
      setSite(current => {
        if (action === 'publish-section' && section) return publishSiteSection(current, json.site, section);
        if (action === 'unpublish' || action === 'undo') return { ...current, published: json.site.published };
        // A pointer gesture can finish during an automatic draft save. Keep
        // edits newer than the submitted snapshot; the next save will use the
        // returned revision and persist them instead of silently reverting.
        if (action === 'draft' && siteHasChanges(current, submittedSite)) return { ...current, published: json.site.published };
        return json.site;
      });
      if (json.warning) setError(json.warning);
      if (openPreview) { setPreviewUrl(previewPath(json.revision)); setViewMode('user'); }
      else if (!automatic) setPreviewUrl('');
      setMessage({
        draft: t('siteBuilder.privateDraftSaved', 'Private draft saved.'),
        publish: t('siteBuilder.changesPublished', 'Website changes published.'),
        unpublish: t('siteBuilder.websiteUnpublished', 'Website unpublished. Your draft is still available.'),
        'publish-section': t('siteBuilder.sectionPublished', 'Section published. Other edits are still in the creator.'),
        undo: t('siteBuilder.publishUndone', 'Previous publication restored. Your draft is still available.'),
        'restore-version': t('siteBuilder.draftVersionRestored', 'Draft version restored.'),
        restore: t('siteBuilder.publishedLayoutRestored', 'The last published layout was restored to your draft.'),
      }[action]);
      if (action === 'unpublish' || (action === 'undo' && !json.site.published)) await loadVideos();
    } catch (err) {
      setAutoFailed(true);
      setError(err instanceof Error ? err.message : t('siteBuilder.saveSiteFailed', 'Could not save website.'));
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  const autoSave = useEffectEvent(() => {
    // Keep half-entered text visible until the form can be saved.
    if ((site.contactUrl.trim() && !isSafeSiteContactUrl(site.contactUrl.trim()))
      || (site.housePlaylistUrl.trim() && !parseHousePlaylistUrl(site.housePlaylistUrl))
      || site.links.some(link => !link.label.trim() || !isSafeSiteUrl(link.url.trim()))
      || site.videoLinks.some(link => !link.trim() || !siteVideoEmbed(link.trim()))) return;
    void saveSite('draft', false, undefined, undefined, true);
  });
  useEffect(() => {
    if (!profile || loading || editingLocked || uploading || reviewOpen || autoFailed || !hasUnsavedChanges) return;
    const timer = window.setTimeout(() => autoSave(), 6000);
    return () => window.clearTimeout(timer);
  }, [site, profile, loading, editingLocked, uploading, reviewOpen, autoFailed, hasUnsavedChanges]);

  function updateBackgroundFrame(target: SiteGraphicTarget, frame: SiteFrame) {
    setSite(current => ({ ...current, backgroundFrames: { ...current.backgroundFrames, [target]: frame } }));
  }

  async function uploadBackground(target: SiteGraphicTarget, file: File, addToGallery = false) {
    if (editingLocked || uploading) return;
    setUploadingBackground(target);
    try {
      const data = new FormData();
      data.set('profileId', profileId);
      data.set('field', SITE_GRAPHIC_FIELD);
      data.set('file', await compressSiteGraphic(file));
      const response = await fetch('/api/profile/upload-graphic', { method: 'POST', body: data });
      const result: { filename?: string; error?: string } = await response.json();
      if (!response.ok || !result.filename) {
        throw new Error(result.error || t('siteBuilder.backgroundUploadFailed', 'Could not upload the background image.'));
      }
      const filename = result.filename;
      setSite(current => addToGallery
        ? { ...current, sections: { ...current.sections, gallery: true }, galleryImages: [...current.galleryImages, filename].slice(0, 12) }
        : { ...current, backgroundImages: { ...current.backgroundImages, [target]: filename } });
    } finally {
      setUploadingBackground(null);
    }
  }

  function removeBackground(target: SiteGraphicTarget) {
    setSite(current => {
      const backgroundImages = { ...current.backgroundImages };
      const backgroundFrames = { ...current.backgroundFrames };
      delete backgroundImages[target];
      delete backgroundFrames[target];
      return { ...current, backgroundImages, backgroundFrames };
    });
  }

  function updateSection(id: SiteSectionId, checked: boolean) {
    setSite(current => ({ ...current, sections: { ...current.sections, [id]: checked } }));
  }

  function reorderSection(from: SiteSectionId, to: SiteSectionId) {
    if (!profile) return;
    setSite(current => ({
      ...current,
      sectionOrder: moveSiteSection(orderedSiteSections(current.sectionOrder, profile.type), from, to),
    }));
  }

  async function uploadVideo() {
    if (!selectedFile || !profile || !enabled || !rightsConfirmed || editingLocked) return;
    if (selectedFile.size > 2 * 1024 * 1024 * 1024) { setError('Maximum video size is 2 GiB.'); return; }
    if (!selectedFile.type.startsWith('video/')) { setError('Choose a video file.'); return; }
    setError(''); setMessage('Preparing secure direct upload…'); setProgress(0);
    cancelledRef.current = false;
    activeUploadIdRef.current = null;
    setUploading(true); setUploadPhase('preparing');
    try {
      if (cancelledRef.current) throw new Error('Upload canceled.');
      const create = await fetch('/api/site-videos', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profileId, title: selectedFile.name.replace(/\.[^.]+$/, '').slice(0, 160),
          fileSizeBytes: selectedFile.size, quality, rightsConfirmed: true,
        }),
      });
      const upload = await create.json() as { id?: string; uploadUrl?: string; error?: string };
      if (!create.ok || !upload.uploadUrl || !upload.id) throw new Error(upload.error || 'Could not create a video upload.');
      activeUploadIdRef.current = upload.id;
      if (cancelledRef.current) throw new Error('Upload canceled.');

      // Avoid proxying large files through the Cloudflare Worker. The Mux
      // signed URL sends the original directly from this browser to Mux.
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhrRef.current = xhr;
        setUploadPhase('transferring');
        xhr.open('PUT', upload.uploadUrl!, true);
        xhr.setRequestHeader('Content-Type', selectedFile.type);
        xhr.upload.onprogress = evt => {
          if (evt.lengthComputable) setProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
        };
        xhr.onerror = () => reject(new Error('Network interrupted. The video is not published; retry with a new upload.'));
        xhr.onabort = () => reject(new Error('Upload canceled.'));
        xhr.onload = () => (xhr.status >= 200 && xhr.status < 300)
          ? resolve() : reject(new Error(`Video transfer failed (HTTP ${xhr.status}).`));
        xhr.send(selectedFile);
      });
      xhrRef.current = null;
      setMessage('Upload received. Video processing can take several minutes. Refresh status below to publish it.');
      setSelectedFile(null); setRightsConfirmed(false);
      if (fileRef.current) fileRef.current.value = '';
      await loadVideos();
    } catch (err) {
      if (cancelledRef.current) {
        const activeId = activeUploadIdRef.current;
        let cancelledSuccessfully = false;
        if (activeId) {
          try {
            const response = await fetch(`/api/site-videos/${activeId}`, { method: 'DELETE' });
            cancelledSuccessfully = response.ok;
          } catch { /* Surface cleanup failure below. */ }
        } else {
          cancelledSuccessfully = true;
        }
        setMessage(cancelledSuccessfully
          ? 'Upload canceled. Nothing from this transfer was published.'
          : 'Transfer stopped. Could not confirm cleanup at Mux; check your video library for a pending upload.');
        await loadVideos().catch(() => {});
      } else {
        setError(err instanceof Error ? err.message : 'Video upload failed.');
        await loadVideos().catch(() => {});
      }
    } finally {
      xhrRef.current = null;
      activeUploadIdRef.current = null;
      cancelledRef.current = false;
      setUploading(false); setUploadPhase('idle');
    }
  }

  function cancelVideoTransfer() {
    if (uploadPhase !== 'preparing' && uploadPhase !== 'transferring') return;
    cancelledRef.current = true;
    xhrRef.current?.abort();
    setMessage('Canceling upload and cleaning up any reserved Mux upload…');
  }

  async function videoAction(video: OwnerVideo, action: 'publish' | 'unpublish' | 'delete') {
    if (editingLocked || uploading) return;
    if (action === 'delete' && !window.confirm('Delete this video from Mux?')) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(`/api/site-videos/${video.id}`, {
        method: action === 'delete' ? 'DELETE' : 'PATCH',
        ...(action === 'delete' ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) }),
      });
      const json = await response.json() as { error?: string };
      if (!response.ok) throw new Error(json.error || 'Video action failed.');
      setMessage(action === 'publish' ? 'Video is public.' : action === 'unpublish' ? 'Video playback was revoked.' : 'Video deleted.');
      await loadVideos();
    } catch (err) { setError(err instanceof Error ? err.message : 'Video update failed.'); }
    finally { setBusy(false); }
  }

  if (loading) return <div className="ih-builder" role="status">{t("siteBuilder.loadingYourWebsiteBuilder", "Loading your website builder…")}</div>;
  if (!profile) return <div className="ih-builder" role="alert">{error || 'Artist or venue not found.'}</div>;

  const checks = checkSiteDraft(site, profile, content);
  const shareCard = profileSiteShareCard(site, profile);
  const checkLabels: Record<SiteCheck['code'], string> = {
    'shows-empty': t('siteBuilder.checkShowsEmpty', 'Upcoming shows is enabled but has no upcoming dates.'),
    'show-unavailable': t('siteBuilder.checkShowUnavailable', 'The featured show has ended, been canceled, or is no longer available.'),
    'release-empty': t('siteBuilder.checkReleaseEmpty', 'New release is enabled but there is no published track.'),
    'release-unavailable': t('siteBuilder.checkReleaseUnavailable', 'The pinned track is unavailable. The latest published track will be used if one exists.'),
    contact: t('siteBuilder.checkContact', 'Contact us needs a valid external address and a visible section.'),
    primary: t('siteBuilder.checkPrimaryFallback', 'The selected primary action is unavailable. The site will use another action if one is available.'),
    'gallery-alt': t('siteBuilder.checkGalleryAlt', 'Add descriptions for gallery images that convey information.'),
    'empty-link': t('siteBuilder.checkEmptyLink', 'Finish each link button with a label and a valid URL.'),
    contrast: t('siteBuilder.checkArtworkContrast', 'Text over this background may be hard to read. Review the preview or change the background.'),
  };
  const textStyles = {
    typography: { theme: t('siteBuilder.styleTheme', 'Theme default'), serif: t('siteBuilder.styleSerif', 'Serif'), condensed: t('siteBuilder.styleDisplay', 'Bold display') },
    textAlign: { theme: t('siteBuilder.styleTheme', 'Theme default'), start: t('siteBuilder.styleStart', 'Start aligned'), center: t('siteBuilder.styleCenter', 'Centered') },
    spacing: { theme: t('siteBuilder.styleTheme', 'Theme default'), compact: t('siteBuilder.styleCompact', 'Compact'), roomy: t('siteBuilder.styleRoomy', 'Roomy') },
  };

  function styleControl<K extends keyof typeof textStyles>(key: K, label: string) {
    return (
      <label className="ih-builder-background">
        {label}
        <select value={site[key]} disabled={editingLocked} onChange={event => setSite(current => ({
          ...current, [key]: event.target.value as SiteConfig[K],
        }))}>
          {Object.entries(textStyles[key]).map(([value, name]) => <option key={value} value={value}>{name as string}</option>)}
        </select>
      </label>
    );
  }

  function openReview() {
    setPreviewUrl(''); setViewMode('admin');
    setReviewOpen(true);
    requestAnimationFrame(() => {
      reviewRef.current?.focus({ preventScroll: true });
      reviewRef.current?.scrollIntoView({ block: 'center' });
    });
  }

  const heroLayoutLabels: Record<SiteConfig['heroLayout'], string> = {
    banner: t('siteBuilder.layoutBanner', 'Banner'),
    centered: t('siteBuilder.layoutCentered', 'Centered'),
    poster: t('siteBuilder.layoutPoster', 'Poster'),
    compact: t('siteBuilder.layoutCompact', 'Compact'),
  };
  const primaryLabels: Record<SiteConfig['primaryAction'], string> = {
    automatic: t('siteBuilder.primaryAutomatic', 'Use first available action'),
    release: t('siteBuilder.primaryRelease', 'Listen to featured release'),
    shows: t('siteBuilder.primaryShows', 'See upcoming shows'),
    music: t('siteBuilder.primaryMusic', 'Listen to music'),
    contact: t('siteBuilder.primaryContact', 'Contact us'),
    merch: t('siteBuilder.primaryMerch', 'Shop merch'),
    none: t('siteBuilder.primaryNone', 'Hide primary action'),
  };

  const publicationStatus = busy ? t('siteBuilder.savingChanges', 'Saving changes…') : site.published
            ? saved.draftDiffers || hasUnsavedChanges
              ? t('siteBuilder.liveWithDraft', 'Live · Private changes pending')
              : t('siteBuilder.liveUpToDate', 'Live · Up to date')
            : hasUnsavedChanges ? t('siteBuilder.draftUnsaved', 'Private draft · Unsaved changes') : t('siteBuilder.privateDraft', 'Private draft');

  const options: { href: BuilderMode; text: string }[] = [
    { href: 'automatic', text: t('siteAuto.automatic', 'Automatic') },
    { href: 'appearance', text: t('siteAuto.appearance', 'Appearance') },
    { href: 'advanced', text: t('siteAuto.advanced', 'Advanced') },
    { href: 'goal', text: t('siteAuto.goal', 'Goal') },
    { href: 'layouts', text: t('siteAuto.layouts', 'Layouts') },
    { href: 'content', text: t('siteAuto.content', 'Content') },
    { href: 'share', text: t('siteAuto.share', 'Share') },
    { href: 'publication', text: t('siteAuto.publication', 'Publication') },
    { href: 'videos', text: t('siteAuto.videos', 'Videos') },
    { href: 'manage', text: t('siteAuto.manage', 'Manage') },
    ...(fanMail ? [{ href: 'followers' as const, text: t('siteAuto.followers', 'Followers') }] : []),
  ];
  const panelOpen = viewMode === 'admin' && !reviewOpen;

  return (
    <section className="ih-builder" data-view-mode={viewMode} data-builder-mode={builderMode} aria-busy={editingLocked || uploading} aria-label={t("siteBuilder.onepageWebsiteAndVideoCreator", "One-page website and video creator")}>
      <div className="ih-builder-mode-selector">
        <PublicNavigation label={t('siteAuto.modes', 'Page creator views')}
          items={options}
          selection={{ value: builderMode, disabled: editingLocked || uploading, onChange: value => {
            if (isBuilderMode(value) && options.some(option => option.href === value)) {
              setBuilderMode(value); setViewMode('admin'); setPreviewUrl(''); setReviewOpen(false);
            }
          } }} />
      </div>
      <div className="ih-builder-head">
        <h1 className={profiles.length > 1 ? 'sr-only' : undefined}>{profile.name}</h1>
        {profiles.length > 1 && <CompactProfilePicker label={t('siteBuilder.chooseProfile', 'Choose profile')} value={profileId} selectedLabel={profile.name}
          disabled={hasUnsavedChanges || editingLocked || uploading}
          options={profiles.map(item => ({ value: item.id, label: `${item.name} · ${item.type === 'ARTIST' ? t('siteBuilder.artistType', 'Artist') : t('siteBuilder.venueType', 'Venue')}` }))}
          onChange={id => router.push(`/app/me/sites/${encodeURIComponent(id)}`)} />}
        {editingLocked || uploading ? (
          <span className="ih-builder-secondary" aria-disabled="true">
            <span className="sr-only">{t("siteBuilder.finishActionBeforeLeaving", "Finish or cancel your current action before leaving")}</span><span aria-hidden="true">←</span>
          </span>
        ) : (
          <Link href={`/app/me/profiles?profile=${profile.id}&workspace=page`} className="ih-builder-secondary" onClick={confirmLeaving} aria-label={t("siteBuilder.backToProfiles", "Back to profiles")} title={t("siteBuilder.backToProfiles", "Back to profiles")}><span aria-hidden="true">←</span></Link>
        )}
        {hasUnsavedChanges && profiles.length > 1 && <p className="ih-builder-mode-hint">{t('siteBuilder.saveBeforeSwitching', 'Save your changes before switching profiles.')}</p>}
      </div>
      <div className="ih-builder-publishing" id="site-builder-publishing">
        {(builderMode === 'automatic' || saved.draftSavedAt) ? <details className="ih-builder-publish-details">
          <summary><span role="status" className="ih-builder-status">
            {publicationStatus}
          </span></summary>
          {saved.draftSavedAt && <p className="ih-builder-note">{t('siteBuilder.lastDraftSave', 'Last draft save · {time}')
            .replace('{time}', formatDate(locale, saved.draftSavedAt, { dateStyle: 'medium', timeStyle: 'short' }))}</p>}
          {builderMode === 'automatic' && <>
            <p>{t('siteAuto.connected', 'Your page is composed from your iHYPE profile. Preview it, add content when ready, and publish when you choose.')}</p>
            {content !== null && (
              <p>{!profile.heroImage && !profile.avatarImage && !site.backgroundImages.hero
                ? t('siteAuto.addArtwork', 'Add artwork to give your page a stronger first impression.')
                : !site.bio && !publicProfileCopy(profile).about
                  ? t('siteAuto.addBio', 'Add a short bio so visitors can get to know you.')
                  : profile.type === 'ARTIST' && !content.tracks.length
                    ? t('siteAuto.addMusic', 'Add a released track so visitors can listen.')
                    : profile.type === 'VENUE' && !content.events.length
                      ? t('siteAuto.addShows', 'Add an upcoming show so visitors know when to visit.')
                      : t('siteAuto.ready', 'Your page is ready to review. Sections without content are left out.')}</p>
            )}
            <Link onClick={confirmLeaving} href={`/app/me/profiles?profile=${profile.id}&workspace=about`}>{t('siteAuto.editProfile', 'Edit profile content')}</Link>
          </>}
        </details> : <p className="ih-builder-status" role="status">{publicationStatus}</p>}
        {(profile.verificationStatus !== 'VERIFIED' || !profile.discoverable) && <p role="status" className="ih-builder-auto-note">{t('siteAuto.verification', 'Verify your profile and enable public discovery before publishing. You can still preview your private page.')}</p>}
        {builderMode === 'automatic' && content === null && <p role="status" className="ih-builder-auto-note">{t('siteBuilder.previewContentUnavailable', 'Music and tour content could not be loaded. Reload to try again.')}</p>}
        {builderMode === 'automatic' && hasUnsavedChanges && <p role="status" className="ih-builder-status">{t('siteAuto.previewSaved', 'Preview shows your last saved draft. Save changes to update it.')}</p>}
        {message && !hasUnsavedChanges && <p role="status" className="ih-builder-status">{message}</p>}
        {error && <p role="alert" className="ih-builder-alert">{error}</p>}
        <div className="ih-builder-publish-buttons">
          {panelOpen && builderMode === 'advanced' && <button disabled={editingLocked || uploading} type="button" onClick={() => {
            const organizer = document.querySelector<HTMLDetailsElement>('.ih-builder-organizer');
            if (organizer) { organizer.open = true; organizer.querySelector('summary')?.focus(); organizer.scrollIntoView({ block: 'center' }); }
          }}>{t('siteBuilder.addOrRestoreSection', 'Add or restore section')}</button>}
          <button id="site-builder-preview" disabled={editingLocked || uploading} type="button" onClick={() => void saveSite('draft', true)}>{t('siteBuilder.previewWebsite', 'Preview')}</button>
          {(builderMode !== 'automatic' || hasUnsavedChanges) && <button disabled={editingLocked || uploading || !hasUnsavedChanges} type="button" onClick={() => void saveSite('draft')}>{t('siteBuilder.savePrivateDraft', 'Save draft')}</button>}
          <button disabled={editingLocked || uploading || profile.verificationStatus !== 'VERIFIED' || !profile.discoverable}
            className="ih-builder-primary" type="button" onClick={openReview}>
            {t('siteBuilder.publishChanges', 'Publish changes')}
          </button>
        </div>
      </div>
      {reviewOpen && (
        <section className="ih-builder-editor ih-builder-review" tabIndex={-1} ref={reviewRef}
          aria-labelledby="ih-builder-review-title">
          <h2 id="ih-builder-review-title">{t('siteBuilder.prePublishCheck', 'Pre-publish check')}</h2>
          {checks.length ? (
            <ul className="ih-builder-review-list">
              {checks.map(check => (
                <li key={`${check.code}-${check.target}`}>
                  <span>{checkLabels[check.code]}</span>
                  <button type="button" onClick={() => focusSetting(check.target)}>
                    {t('siteBuilder.reviewSetting', 'Review setting')}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p>{t('siteBuilder.reviewReady', 'No missing or unavailable content found.')}</p>}
          <div className="ih-builder-publish-buttons">
            <button type="button" onClick={() => setReviewOpen(false)}>{t('siteBuilder.backToEditing', 'Back to editing')}</button>
            <button type="button" className="ih-builder-primary" disabled={editingLocked || uploading}
              onClick={() => void saveSite('publish')}>
              {checks.length ? t('siteBuilder.publishWithFindings', 'Publish anyway') : t('siteBuilder.confirmPublishSite', 'Publish website')}
            </button>
          </div>
        </section>
      )}
      {previewUrl && (
        <section className="ih-builder-visitor-preview" aria-label={t('siteBuilder.visitorPreview', 'Visitor preview')}>
          <div className="ih-builder-publish-buttons">
            <button type="button" aria-pressed={previewWidth === 390} onClick={() => setPreviewWidth(390)}>{t('siteBuilder.phonePreview', 'Phone')}</button>
            <button type="button" aria-pressed={previewWidth === 1080} onClick={() => setPreviewWidth(1080)}>{t('siteBuilder.desktopPreview', 'Desktop')}</button>
            <button type="button" onClick={() => { setPreviewUrl(''); setViewMode('admin'); }}>{t('siteBuilder.closeVisitorPreview', 'Close preview')}</button>
          </div>
          <label className="ih-builder-background">
            {t('siteBuilder.previewAudience', 'View as')}
            <select value={audience} onChange={event => {
              switch (event.currentTarget.value) {
                case 'follower': setAudience('follower'); break;
                case 'creator': setAudience('creator'); break;
                default: setAudience('visitor');
              }
            }}>
              <option value="visitor">{t('siteBuilder.previewFirstVisitor', 'First-time visitor')}</option>
              <option value="follower">{t('siteBuilder.previewFollower', 'Signed-in follower')}</option>
              <option value="creator">{t('siteBuilder.previewCreator', 'Artist or venue')}</option>
            </select>
          </label>
          <p className="ih-builder-note">{t('siteBuilder.simulatedPreviewHint', 'Private draft preview. Simulated Hype and recommendation actions are disabled.')}</p>
          {checks.some(check => check.code === 'contrast') && <p role="status">{checkLabels.contrast}</p>}
          <div className="ih-builder-preview-scroll">
            <iframe src={`${previewUrl}&${new URLSearchParams({ audience })}`} data-preview-size={previewWidth === 390 ? 'phone' : 'desktop'} width={previewWidth} title={t('siteBuilder.visitorPreview', 'Visitor preview')} />
          </div>
        </section>
      )}
      {site.published && publicUrl && !editingLocked && !uploading && (
        <div className="ih-builder-live">
          <a href={publicUrl} rel="noopener noreferrer" target="_blank">{t("creatorReadiness.openPublic", "Open public website")}</a>
          <button type="button" onClick={copyPublicLink}>{t('siteBuilder.copyLink', 'Copy link')}</button>
        </div>
      )}
      {panelOpen && builderMode === 'automatic' && (
        <div className="ih-builder-auto" data-builder-panel="automatic">
          <EmbeddedSitePreview key={saved.revision ?? profile.id} title={t('siteAuto.preview', 'Automatic page preview')} profileId={profile.id} onEdit={editPreview}
            src={`${publicUrl}?preview=draft&embedded=1&edit=1&audience=visitor${saved.revision ? '&version=' + encodeURIComponent(saved.revision) : ''}`} />
        </div>
      )}
      {panelOpen && builderMode === 'manage' && <section data-builder-panel="manage" className="ih-builder-owner-tools" aria-label={t('siteBuilder.ownerTools', 'Manage your profile')}>
        <h2>{t('siteBuilder.ownerTools', 'Manage your profile')}</h2>
        <p className="ih-builder-note">{t('siteBuilder.ownerToolsHint', 'These tools open separately, so you can keep your draft here.')}</p>
        <div className="ih-builder-owner-links">
          <Link href={`/app/me/${profile.type === 'VENUE' ? 'venues' : 'artists'}/${encodeURIComponent(profile.slug)}/dashboard`} target="_blank" rel="noopener noreferrer">{t('siteBuilder.ownerDashboard', 'Dashboard')} ↗</Link>
          <Link href={`/app/me/${profile.type === 'VENUE' ? 'venues' : 'artists'}/${encodeURIComponent(profile.slug)}/booking-inbox`} target="_blank" rel="noopener noreferrer">{t('siteBuilder.bookingInbox', 'Booking inbox')} ↗</Link>
          {profile.type === 'VENUE' && <Link href={`/app/me/venues/${encodeURIComponent(profile.slug)}/calendar`} target="_blank" rel="noopener noreferrer">{t('siteBuilder.showCalendar', 'Show calendar')} ↗</Link>}
          {nextScannableShow && nextScannableShow.kind === 'show' && <Link href={`/app/me/shows/${encodeURIComponent(nextScannableShow.slug)}/scan`} target="_blank" rel="noopener noreferrer">{t('siteBuilder.scanTickets', 'Scan tickets')} ↗</Link>}
        </div>
      </section>}
      {panelOpen && builderMode === 'followers' && fanMail && <section data-builder-panel="followers" className="ih-builder-editor" aria-label={t('artistsSlugDashboardPage.sendFanMail', 'Email my followers')}>
        <h2>{t('artistsSlugDashboardPage.sendFanMail', 'Email my followers')}</h2>
        <p>{t('fanMailButton.hint', 'This emails everyone currently following you (with notifications on). Limited to once every 7 days.')}</p>
        <FanMailButton profileId={profile.id} senderName={profile.name} replyEmail={fanMail.replyEmail}
          label={t('artistsSlugDashboardPage.sendFanMail', 'Email my followers')} />
      </section>}
      {panelOpen && builderMode === 'advanced' && <div className="ih-builder-grid" data-builder-panel="advanced">
        <SiteCreatorCanvas
          profile={profile}
          site={site}
          content={content}
          videos={videos}
          disabled={editingLocked || uploading}
          onReorder={reorderSection}
          onVisibility={updateSection}
          onGeometry={(id, rect) => setSite(current => {
            const sectionGeometry = { ...current.sectionGeometry };
            if (rect) sectionGeometry[id] = rect; else delete sectionGeometry[id];
            return { ...current, sectionGeometry };
          })}
          featureSettings={section => (
            <FeatureSchedule key={`${section}-${saved.revision}`} section={section} disabled={editingLocked || uploading}
              pinned={Boolean(section === 'shows' ? site.featuredShowId : site.featuredReleaseId)}
              schedule={site.featureSchedules[section]} onChange={schedule => setSite(current => {
                const featureSchedules = { ...current.featureSchedules };
                if (schedule) featureSchedules[section] = schedule;
                else delete featureSchedules[section];
                return { ...current, featureSchedules };
              })} />
          )}
          onFeaturedShow={featuredShowId => setSite(current => ({ ...current, featuredShowId }))}
          onFeaturedRelease={featuredReleaseId => setSite(current => ({ ...current, featuredReleaseId }))}
          onModuleLayout={(module, layout) => setSite(current => ({
            ...current, moduleLayouts: { ...current.moduleLayouts, [module]: layout },
          }))}
          onModuleBackground={(id, background) => setSite(current => ({
            ...current, moduleBackgrounds: { ...current.moduleBackgrounds, [id]: background },
          }))}
          onFrame={updateBackgroundFrame}
          uploadingBackground={uploadingBackground}
          onUploadBackground={uploadBackground}
          onRemoveBackground={removeBackground}
          onContactChange={contactUrl => setSite(current => ({ ...current, contactUrl }))}
          onHousePlaylistChange={value => setSite(current => ({ ...current, housePlaylistUrl: value }))}
          onLinksChange={(links) => setSite(current => ({ ...current, links }))}
          onLeave={confirmLeaving}
        />
      </div>}
      {panelOpen && builderMode === 'appearance' && <section data-builder-panel="appearance" className="ih-builder-editor" id="ih-builder-appearance" tabIndex={-1} aria-label={t('siteBuilder.appearancePanel', 'Appearance')}>
          <div className="ih-builder-step"><h2>{t("siteBuilder.chooseYourLook", "Choose your look")}</h2></div>
          <div className="ih-builder-themes">
            {siteThemes.map(themeId => (
              <button
                key={themeId} type="button" disabled={editingLocked}
                className={`ih-builder-theme ih-builder-theme--${themeId} ${site.theme === themeId ? 'is-selected' : ''}`}
                style={{ background: profileMicrositeThemePalettes[themeId].background, color: profileMicrositeThemePalettes[themeId].ink, borderColor: profileMicrositeThemePalettes[themeId].accent }}
                aria-pressed={site.theme === themeId}
                onClick={() => setSite(current => ({ ...current, theme: themeId }))}
              >{themeId === 'spotlight' ? 'Spotlight' : themeId === 'paper' ? 'Paper' : 'Electric'}</button>
            ))}
          </div>

          {styleControl('typography', t('siteBuilder.headingStyle', 'Heading style'))}
          {styleControl('textAlign', t('siteBuilder.textAlignment', 'Text alignment'))}
          {styleControl('spacing', t('siteBuilder.pageSpacing', 'Page spacing'))}

          <SiteBackgroundSelect
            label={t('siteBuilder.pageBackground', 'Page background')}
            value={site.pageBackground}
            disabled={editingLocked || uploading}
            hasImage={Boolean(site.backgroundImages.page)}
            theme={site.theme}
            frame={siteBackgroundImage(site, profile, 'page') ? site.backgroundFrames.page ?? DEFAULT_SITE_FRAME : undefined}
            onFrame={frame => updateBackgroundFrame('page', frame)}
            uploading={uploadingBackground === 'page'}
            onUpload={file => uploadBackground('page', file)}
            onRemove={() => removeBackground('page')}
            onChange={pageBackground => setSite(current => ({ ...current, pageBackground }))}
          />
          <div className="ih-builder-step"><h2>{t("siteBuilder.writeAShortIntroduction", "Write a short introduction")}</h2></div>
          <label className="ih-builder-field" htmlFor="ih-builder-tagline">{t("siteBuilder.headlineOrTagline", "Headline or tagline")}</label>
          <input id="ih-builder-tagline" disabled={editingLocked} maxLength={180} value={site.tagline}
            onChange={e => setSite(current => ({ ...current, tagline: e.target.value }))}
            placeholder={t("siteBuilder.aNewSoundForThe", "A new sound for the next generation…")} />
          <small>{t("siteBuilder.leaveBlankToUseYour", "Leave blank to use your iHYPE profile headline.")}</small>

          <label className="ih-builder-field" htmlFor="ih-builder-layout">{t('siteBuilder.heroLayout', 'Header layout')}</label>
          <select id="ih-builder-layout" disabled={editingLocked} value={site.heroLayout}
            onChange={e => setSite(current => ({ ...current, heroLayout: e.target.value as SiteConfig['heroLayout'] }))}>
            {siteHeroLayouts.map(layout => <option key={layout} value={layout}>{heroLayoutLabels[layout]}</option>)}
          </select>
          <label className="ih-builder-field" htmlFor="ih-builder-primary-action">{t('siteBuilder.primaryAction', 'Primary action')}</label>
          <select id="ih-builder-primary-action" disabled={editingLocked} value={site.primaryAction}
            onChange={event => setSite(current => ({ ...current, primaryAction: event.target.value as SiteConfig['primaryAction'] }))}>
            {sitePrimaryActions.filter(action => profile.type !== 'VENUE' || (action !== 'release' && action !== 'music'))
              .map(action => <option key={action} value={action}>{primaryLabels[action]}</option>)}
          </select>
          <small>{t('siteBuilder.primaryActionHint', 'If the selected section is hidden or empty, the site uses the first available action.')}</small>
        </section>}
        {panelOpen && builderMode === 'goal' && <section data-builder-panel="goal" className="ih-builder-editor" aria-label={t('siteBuilder.pageGoal', 'Page goal')}>
          <h2>{t('siteBuilder.pageGoal', 'Page goal')}</h2>
          <label className="ih-builder-background">
            {t('siteBuilder.choosePageGoal', 'What should visitors do first?')}
            <select value={goal} disabled={editingLocked} onChange={event => setGoal(event.target.value as typeof goal)}>
              {profile.type === 'ARTIST' && <option value="release">{t('siteBuilder.goalRelease', 'Promote a release')}</option>}
              <option value="shows">{t('siteBuilder.goalShow', 'Fill a show')}</option>
              <option value="contact">{t('siteBuilder.goalBooking', 'Get booking inquiries')}</option>
            </select>
          </label>
          <div className="ih-builder-publish-buttons">
            <button type="button" disabled={editingLocked} onClick={() => setSite(current => ({
              ...current, sectionOrder: [goal, ...current.sectionOrder.filter(id => id !== goal)],
            }))}>{t('siteBuilder.moveGoalSection', 'Move {section} to the top').replace('{section}', siteSectionLabels[goal])}</button>
            <button type="button" disabled={editingLocked} onClick={() => setSite(current => ({
              ...current, primaryAction: goal,
            }))}>{t('siteBuilder.setGoalButton', 'Set button to “{action}”').replace('{action}', primaryLabels[goal])}</button>
            {!site.sections[goal] && <button type="button" disabled={editingLocked}
              onClick={() => updateSection(goal, true)}>{t('siteBuilder.showGoalSection', 'Show {section}').replace('{section}', siteSectionLabels[goal])}</button>}
          </div>
        </section>}
        {panelOpen && builderMode === 'layouts' && <div data-builder-panel="layouts"><SiteStarterLayouts profileType={profile.type} site={site} disabled={editingLocked || uploading} onApply={setSite} /></div>}
        {panelOpen && builderMode === 'content' && <div data-builder-panel="content"><SiteMediaSettings site={site} profile={profile} disabled={editingLocked || uploading} onLeave={confirmLeaving}
          onChange={patch => setSite(current => ({ ...current, ...patch }))}
          onUploadHero={file => uploadBackground('hero', file)}
          onRemoveHero={() => removeBackground('hero')}
          onUploadGallery={file => uploadBackground('gallery', file, true)} /></div>}

      {panelOpen && builderMode === 'share' && <section data-builder-panel="share" className="ih-builder-editor ih-builder-publication-options" aria-label={t('siteBuilder.sharePreview', 'Shared link preview')}>
        <h2>{t('siteBuilder.sharePreview', 'Shared link preview')}</h2>
        <label className="ih-builder-background">
          {t('siteBuilder.shareTitle', 'Share title')}
          <input type="text" maxLength={70} value={site.shareTitle} disabled={editingLocked}
            onChange={event => setSite(current => ({ ...current, shareTitle: event.target.value }))} />
        </label>
        <label className="ih-builder-background">
          {t('siteBuilder.shareDescription', 'Share description')}
          <textarea maxLength={160} rows={3} value={site.shareDescription} disabled={editingLocked}
            onChange={event => setSite(current => ({ ...current, shareDescription: event.target.value }))} />
        </label>
        <label className="ih-builder-background">
          {t('siteBuilder.uploadShareImage', 'Upload share image')}
          <input type="file" accept="image/jpeg,image/png,image/gif,image/webp" disabled={editingLocked || uploading}
            onChange={event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              setShareError('');
              void uploadBackground('share', file).catch(cause => setShareError(
                cause instanceof Error ? cause.message : t('siteBuilder.shareImageFailed', 'Could not upload the share image.'),
              ));
            }} />
        </label>
        {uploadingBackground === 'share' && <small role="status">{t('siteBuilder.uploadingShareImage', 'Uploading share image…')}</small>}
        {shareError && <small role="alert">{shareError}</small>}
        {site.backgroundImages.share && <button type="button" disabled={editingLocked} onClick={() => removeBackground('share')}>
          {t('siteBuilder.removeShareImage', 'Use profile header artwork')}
        </button>}
        {site.backgroundImages.page && site.backgroundImages.share !== site.backgroundImages.page && (
          <button type="button" disabled={editingLocked} onClick={() => setSite(current => ({
            ...current, backgroundImages: { ...current.backgroundImages, share: current.backgroundImages.page },
          }))}>{t('siteBuilder.sharePageArtwork', 'Use uploaded page background for sharing')}</button>
        )}
        <article className="ih-builder-share-card">
          {shareCard.image && <img src={shareCard.image} alt="" loading="lazy" />}
          <div>
            <small>{publicUrl}</small>
            <strong>{shareCard.title}</strong>
            <p>{shareCard.description}</p>
          </div>
        </article>
      </section>}

      {panelOpen && builderMode === 'publication' && <section data-builder-panel="publication" className="ih-builder-editor ih-builder-publication-options" aria-label={t('siteBuilder.publicationOptions', 'Publication options')}>
        <h2>{t('siteBuilder.publicationOptions', 'Publication options')}</h2>
        {profile.verificationStatus === 'VERIFIED' && profile.discoverable && site.published && (
          <>
            <label className="ih-builder-background">
              Publish one section
              <select value={publishSection} disabled={editingLocked}
                onChange={event => setPublishSection(event.target.value as SiteSectionId)}>
                {orderedSiteSections(site.sectionOrder, profile.type).map(id =>
                  <option key={id} value={id}>{siteSectionLabels[id]}</option>)}
              </select>
            </label>
            <div className="ih-builder-publish-buttons">
              <button type="button" disabled={editingLocked || uploading || (!hasUnsavedChanges && !saved.draftDiffers)}
                onClick={() => void saveSite('publish-section', false, publishSection)}>{t('siteBuilder.publishNamedSection', 'Publish {section}').replace('{section}', siteSectionLabels[publishSection])}</button>
              {saved.canUndo && <button type="button" disabled={editingLocked || uploading}
                onClick={() => void saveSite('undo')}>{t('siteBuilder.undoPublish', 'Undo last publish')}</button>}
            </div>
          </>
        )}
        {profile.verificationStatus !== 'VERIFIED' || !profile.discoverable ? (
          <p className="ih-builder-note">{t('siteBuilder.publishEligibility', 'Publishing requires a verified profile with public discovery enabled.')}</p>
        ) : null}
        <div className="ih-builder-save">
          {saved.draftHistory?.map(version => (
            <button key={version.id} type="button" disabled={editingLocked || uploading} onClick={() => {
              if (hasUnsavedChanges && !window.confirm(t('siteBuilder.confirmRestoreDraftVersion', 'Replace your unsaved edits with this draft version?'))) return;
              void saveSite('restore-version', false, undefined, version.id);
            }}>{t('siteBuilder.restoreDraftVersion', 'Restore draft from {time}')
              .replace('{time}', formatDate(locale, version.savedAt, { dateStyle: 'medium', timeStyle: 'medium' }))}</button>
          ))}
          {saved.hasPublished && (
            <button type="button" disabled={editingLocked || uploading} onClick={() => {
              if (window.confirm(t('siteBuilder.confirmRestore', 'Replace this draft with the last published layout?'))) void saveSite('restore');
            }}>{t('siteBuilder.restorePublished', 'Restore last published layout')}</button>
          )}
          {saved.hasPublished && (
            <button type="button" disabled={editingLocked || uploading} onClick={() => {
              if (window.confirm(t('siteBuilder.confirmUnpublish', 'Hide this website from visitors?'))) void saveSite('unpublish');
            }}>{t('siteBuilder.unpublishWebsite', 'Unpublish website')}</button>
          )}
        </div>
      </section>}

      {panelOpen && builderMode === 'videos' && <div data-builder-panel="videos" className="ih-builder-video" id="site-owner-video-panel" tabIndex={-1}>
        <div className="ih-builder-step"><h2>{t("siteBuilder.uploadAndPublishVideos", "Upload and publish videos")}</h2></div>
        <p>{t("siteBuilder.upload1080pOrTrue4K", "Upload 1080p or true 4K directly to Mux. Viewers get adaptive playback.")}</p>
        {!enabled ? (
          <p className="ih-builder-note" role="status">{t("siteBuilder.videoUploadsWillBeAvailable", "Video uploads will be available once iHYPE configures its Mux API token, webhook and spending caps. Your website builder is available now.")}</p>
        ) : (
          <div className="ih-builder-upload-form">
            <label className="ih-builder-field" htmlFor="ih-video-file">{t("siteBuilder.videoFileMaximum2GiB", "Video file (max 2 GiB / 15 minutes)")}</label>
            <input id="ih-video-file" type="file" accept="video/*" ref={fileRef} disabled={uploading}
              onChange={e => setSelectedFile(e.target.files?.[0] || null)} />
            {selectedFile && <small>{selectedFile.name}</small>}
            <small>{t('siteBuilder.betaDurationLimit', 'Videos are limited to 15 minutes. Longer clips are rejected by Mux processing rules.')}</small>
            <label className="ih-builder-field" htmlFor="ih-video-quality">{t("siteBuilder.maximumPlaybackQuality", "Maximum playback quality")}</label>
            <select id="ih-video-quality" value={quality} disabled={uploading}
              onChange={e => setQuality(e.target.value as '1080p' | '2160p')}>
              <option value="1080p">{t("siteBuilder.1080pRecommendedLowerStorageCosts", "1080p (recommended, lower storage costs)")}</option>
              <option value="2160p">{t("siteBuilder.4K2160pHigherStorageAnd", "4K / 2160p (higher storage and delivery costs)")}</option>
            </select>
            <label className="ih-builder-section">
              <input type="checkbox" checked={rightsConfirmed} disabled={uploading}
                onChange={e => setRightsConfirmed(e.target.checked)} />
              <span><strong>{t("siteBuilder.iHaveTheRightsAnd", "I have the rights and permission to upload this video")}</strong>
                <small>{t("siteBuilder.onlyUploadContentYouOwn", "Only upload content you own or are licensed to use; publish after review.")}</small></span>
            </label>
            <div className="ih-builder-save">
              <button type="button" className="ih-builder-primary" disabled={!selectedFile || !rightsConfirmed || uploading || editingLocked}
                onClick={uploadVideo}>{uploading
                  ? `Uploading… ${progress}%`
                  : 'Upload video'}</button>
              {(uploadPhase === 'preparing' || uploadPhase === 'transferring') && (
                <button type="button" onClick={cancelVideoTransfer} disabled={cancelledRef.current}>
                  {t('siteBuilder.cancelVideoUpload', 'Cancel upload')}
                </button>
              )}
            </div>
            {uploading && <progress value={progress} max={100} aria-label={t("siteBuilder.videoUploadProgress", "Video upload progress")} />}
          </div>
        )}

        {enabled && !site.published && (
          <p className="ih-builder-note" role="status">
            {t('siteBuilder.publishWebsiteBeforeVideos', 'Publish your website before making any video publicly playable. Uploading and reviewing private videos is still available.')}
          </p>
        )}
        <div className="ih-builder-step"><h3>{t("siteBuilder.yourVideos", "Your videos")}</h3></div>
        <button type="button" className="ih-builder-secondary" onClick={() => loadVideos().catch(e => setError(String(e)))} disabled={uploading || busy}>{t("siteBuilder.refreshProcessingStatus", "Refresh processing status")}</button>
        {videos.length === 0 ? <p>{t("siteBuilder.noVideosYetPublishedVideos", "No videos yet. Published videos appear automatically on your one-page site.")}</p> : (
          <div className="ih-builder-video-list">
            {videos.map(video => (
              <div className="ih-builder-video-row" key={video.id}>
                <div>
                  <strong>{video.title}</strong>
                  <small>{video.quality === '2160p' ? '4K' : '1080p'} · {video.status.toLowerCase()} · {video.isPublished ? 'Public' : 'Private'}</small>
                </div>
                <div className="ih-builder-video-actions">
                  {(video.isPublished || video.muxPlaybackId) ? (
                    // Keep the emergency revoke control visible even after a
                    // Mux processing error or when new uploads are disabled.
                    <button type="button" disabled={editingLocked || uploading}
                      onClick={() => videoAction(video, 'unpublish')}>{t('siteBuilder.unpublishVideo', 'Unpublish')}</button>
                  ) : video.status === 'READY' && (
                    <button type="button"
                      disabled={editingLocked || uploading || !enabled || !site.published
                        || profile.verificationStatus !== 'VERIFIED' || !profile.discoverable}
                      onClick={() => videoAction(video, 'publish')}>{t('siteBuilder.publishVideo', 'Publish')}</button>
                  )}
                  <button type="button" disabled={editingLocked} onClick={() => videoAction(video, 'delete')}>{t("siteBuilder.delete", "Delete")}</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>}
    </section>
  );
}

function localScheduleTime(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function FeatureSchedule({ section, pinned, disabled, schedule, onChange }: {
  section: 'shows' | 'release';
  pinned: boolean;
  disabled: boolean;
  schedule: SiteConfig['featureSchedules']['shows'];
  onChange: (schedule: SiteConfig['featureSchedules']['shows']) => void;
}) {
  const { locale, t } = useI18n();
  const [start, setStart] = useState(localScheduleTime(schedule?.startsAt));
  const [end, setEnd] = useState(localScheduleTime(schedule?.endsAt));
  const [error, setError] = useState('');
  if (!pinned) return null;
  const windowLabel = (() => {
    if (!schedule) return '';
    const { startsAt: from, endsAt: until } = schedule;
    const options = { dateStyle: 'medium', timeStyle: 'short' } as const;
    return t('siteBuilder.featureWindowRange', 'Feature window set for {start} to {end}.')
      .replace('{start}', formatDate(locale, from, options))
      .replace('{end}', formatDate(locale, until, options));
  })();
  return (
    <form className="ih-builder-background" onSubmit={event => {
      event.preventDefault();
      const startsAt = new Date(start);
      const endsAt = new Date(end);
      if (!(startsAt.getTime() < endsAt.getTime())) {
        setError(t('siteBuilder.invalidFeatureWindow', 'Choose an end time after the start time.'));
        return;
      }
      setError('');
      onChange({ startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() });
    }}>
      <label>{t('siteBuilder.featureStarts', 'Start featuring')}<input type="datetime-local" required value={start} disabled={disabled} onChange={event => setStart(event.target.value)} /></label>
      <label>{t('siteBuilder.featureEnds', 'Stop featuring')}<input type="datetime-local" required value={end} disabled={disabled} onChange={event => setEnd(event.target.value)} /></label>
      <small>{section === 'shows'
        ? t('siteBuilder.showWindowHint', 'Times use your device’s time zone. Outside this window, the page shows the next upcoming show.')
        : t('siteBuilder.releaseWindowHint', 'Times use your device’s time zone. Outside this window, the page shows the latest available release.')}</small>
      {error && <small role="alert">{error}</small>}
      <div className="ih-builder-publish-buttons">
        <button type="submit" disabled={disabled}>{t('siteBuilder.setFeatureWindow', 'Set feature window')}</button>
        {schedule && <button type="button" disabled={disabled} onClick={() => {
          setStart('');
          setEnd('');
          setError('');
          onChange(undefined);
        }}>{t('siteBuilder.removeFeatureWindow', 'Remove feature window')}</button>}
      </div>
      {schedule && <small role="status">{windowLabel}</small>}
    </form>
  );
}

