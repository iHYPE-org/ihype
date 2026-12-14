import Link from 'next/link';

export function SiteFeaturedShow({ title, marker, startsAt, doorTime, venue, href, action, external = false }: {
  title: string;
  marker: string;
  startsAt: string;
  doorTime: string;
  venue: string;
  href?: string;
  action?: string;
  external?: boolean;
}) {
  return (
    <article className="ih-site-featured-show" data-featured>
      <small>{marker}</small>
      <h3>{title}</h3>
      <time dateTime={startsAt}>{doorTime}</time>
      {venue && <p>{venue}</p>}
      {href && action && (
        <Link prefetch={false} href={href} className="ih-site-button"
          target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}
          aria-label={`${action} · ${title}`}>{action}</Link>
      )}
    </article>
  );
}
