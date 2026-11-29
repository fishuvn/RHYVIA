import { Fragment } from 'react';
import {
  normalizeSafeHttpUrl,
  renderSafePlainMarkdown,
  type SafeBlock,
  type SafeInline,
} from '@/lib/markdown/sanitize';
import { cn } from '@/lib/utils';

interface SafeMarkdownBodyProps {
  content: string;
  className?: string;
}

function renderInlines(inlines: SafeInline[], keyPrefix: string) {
  return inlines.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case 'text':
        return <Fragment key={key}>{node.text}</Fragment>;
      case 'code':
        return (
          <code
            key={key}
            className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[0.875em] text-ink"
          >
            {node.code}
          </code>
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-ink">
            {renderInlines(node.children, `${key}-b`)}
          </strong>
        );
      case 'link': {
        const safeHref = normalizeSafeHttpUrl(node.href);
        if (!safeHref) {
          return <Fragment key={key}>{node.label}</Fragment>;
        }
        return (
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="font-medium text-cobalt underline decoration-cobalt/40 underline-offset-2 transition-colors hover:decoration-cobalt break-all"
          >
            {node.label}
          </a>
        );
      }
      default:
        return null;
    }
  });
}

function renderBlock(block: SafeBlock, index: number) {
  const key = `block-${index}`;
  switch (block.type) {
    case 'heading': {
      const content = renderInlines(block.inlines, key);
      if (block.level === 1) {
        return (
          <h2 key={key} className="font-display text-lg font-bold tracking-tight text-ink">
            {content}
          </h2>
        );
      }
      if (block.level === 2) {
        return (
          <h3 key={key} className="font-display text-base font-bold tracking-tight text-ink">
            {content}
          </h3>
        );
      }
      return (
        <h4 key={key} className="font-display text-sm font-bold tracking-tight text-ink">
          {content}
        </h4>
      );
    }
    case 'paragraph':
      return (
        <p key={key} className="max-w-[70ch] text-sm leading-relaxed text-ink break-words">
          {renderInlines(block.inlines, key)}
        </p>
      );
    case 'list':
      return (
        <ul
          key={key}
          className="max-w-[70ch] list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink"
        >
          {block.items.map((itemInlines, itemIndex) => (
            <li key={`${key}-li-${itemIndex}`} className="break-words">
              {renderInlines(itemInlines, `${key}-li-${itemIndex}`)}
            </li>
          ))}
        </ul>
      );
    case 'codeblock':
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded-lg border border-line bg-subtle px-3.5 py-2.5 font-mono text-xs leading-relaxed text-ink"
        >
          <code>{block.code}</code>
        </pre>
      );
    default:
      return null;
  }
}

export function SafeMarkdownBody({ content, className }: SafeMarkdownBodyProps) {
  const blocks = renderSafePlainMarkdown(content);
  if (blocks.length === 0) {
    return null;
  }

  return <div className={cn('space-y-3', className)}>{blocks.map(renderBlock)}</div>;
}
