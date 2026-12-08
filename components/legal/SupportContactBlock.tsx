import { resolveSupportContact, type SupportContactConfig } from '@/lib/legal/support';

interface SupportContactBlockProps {
  contact?: SupportContactConfig;
}

export function SupportContactBlock({ contact = resolveSupportContact() }: SupportContactBlockProps) {
  return (
    <div id="support" className="space-y-3 text-sm leading-relaxed text-ink-secondary">
      {contact.configured ? (
        <ul className="list-disc space-y-1.5 pl-5">
          {contact.supportUrl ? (
            <li>
              <strong>Support Portal:</strong>{' '}
              <a
                href={contact.supportUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-cobalt underline underline-offset-2 hover:opacity-80"
              >
                {contact.supportUrl}
              </a>
            </li>
          ) : null}
          {contact.supportEmail ? (
            <li>
              <strong>Support Email:</strong>{' '}
              <a
                href={`mailto:${contact.supportEmail}`}
                className="font-medium text-cobalt underline underline-offset-2 hover:opacity-80"
              >
                {contact.supportEmail}
              </a>
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="rounded-lg border border-line bg-subtle px-4 py-3 text-sm text-ink-secondary">
          <strong className="text-ink">Support channel pending configuration:</strong>{' '}
          {contact.unconfiguredNotice}
        </p>
      )}

      <p className="text-sm text-ink-secondary">
        <strong>Public Source Repository:</strong>{' '}
        <a
          href={contact.sourceRepoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-cobalt underline underline-offset-2 hover:opacity-80"
        >
          github.com/fishuvn/RHYVIA
        </a>
      </p>
    </div>
  );
}
