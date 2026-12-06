import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TurnstileWidget } from '@/components/security/TurnstileWidget';
import PrivacyPolicyPage from '@/app/privacy/page';
import AccountDeleteInfoPage from '@/app/account/delete/page';

describe('Gate E2.1 Shield — TurnstileWidget & Privacy Disclosures UI', () => {
  it('renders explicit Turnstile container when siteKey is provided and returns null when unconfigured', () => {
    const { container: empty } = render(<TurnstileWidget action="login" siteKey="" />);
    expect(empty.innerHTML).toBe('');

    render(<TurnstileWidget action="login" siteKey="0x4AAAAAA_WIDGET_KEY" />);
    expect(screen.getByTestId('turnstile-widget-login')).toBeTruthy();
  });

  it('discloses intended Cloudflare R2 public/private architecture and keeps unresolved legal placeholders explicit', async () => {
    const { container } = render(<PrivacyPolicyPage />);
    const text = container.textContent ?? '';
    expect(text).toContain('Pre-Release Draft');
    expect(text).toContain('Cloudflare R2');
    expect(text).toContain('private Cloudflare R2 bucket');
    expect(text).toContain('Cloudflare Turnstile');
    expect(text).toContain('[Placeholder');
    expect(text).toContain('not yet provisioned');

    const { container: delContainer } = render(await AccountDeleteInfoPage());
    expect(delContainer.textContent ?? '').toContain('Cloudflare R2');
  });
});
