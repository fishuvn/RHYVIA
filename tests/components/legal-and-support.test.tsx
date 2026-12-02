import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import PrivacyPolicyPage, { metadata as privacyMetadata } from '@/app/privacy/page';
import TermsOfServicePage, { metadata as termsMetadata } from '@/app/terms/page';
import AccountDeleteInfoPage, { metadata as deleteMetadata } from '@/app/account/delete/page';
import { Footer } from '@/components/layout/Footer';
import { SupportContactBlock } from '@/components/legal/SupportContactBlock';
import { PUBLIC_SOURCE_REPO_URL, resolveSupportContact } from '@/lib/legal/support';
import { evaluateRouteAccess } from '@/lib/auth/route-policy';

describe('Public legal routes, metadata, support config & footer links (M7.9)', () => {
  it('allows unauthenticated access to /privacy, /terms, and /account/delete', () => {
    for (const pathname of ['/privacy', '/terms', '/account/delete']) {
      expect(evaluateRouteAccess(pathname, null)).toEqual({ allow: true });
    }
  });

  it('exports accurate page titles and descriptions for /privacy, /terms, and /account/delete', () => {
    expect(privacyMetadata.title).toBe('Privacy Policy — RHYVIA');
    expect(String(privacyMetadata.description)).toContain('RHYVIA');
    expect(termsMetadata.title).toBe('Terms of Service — RHYVIA');
    expect(String(termsMetadata.description)).toContain('RHYVIA');
    expect(deleteMetadata.title).toBe('Account Deletion & Data Retention — RHYVIA');
  });

  it('degrades support contact gracefully when unconfigured and rejects placeholder or insecure values', () => {
    const empty = resolveSupportContact({});
    expect(empty.configured).toBe(false);
    expect(empty.supportUrl).toBeNull();
    expect(empty.supportEmail).toBeNull();
    expect(empty.sourceRepoUrl).toBe(PUBLIC_SOURCE_REPO_URL);

    const rejected = resolveSupportContact({
      NEXT_PUBLIC_SUPPORT_URL: 'http://insecure.rhyvia.invalid/help',
      NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.com',
    });
    expect(rejected.configured).toBe(false);
    expect(rejected.supportUrl).toBeNull();
    expect(rejected.supportEmail).toBeNull();

    const valid = resolveSupportContact({
      NEXT_PUBLIC_SUPPORT_URL: 'https://help.rhyvia.org/support',
      NEXT_PUBLIC_SUPPORT_EMAIL: 'helpdesk@rhyvia.org',
    });
    expect(valid.configured).toBe(true);
    expect(valid.supportUrl).toBe('https://help.rhyvia.org/support');
    expect(valid.supportEmail).toBe('helpdesk@rhyvia.org');
  });

  it('renders /privacy with core data disclosures, unconfigured support notice, and zero secret leaks', () => {
    const { container } = render(<PrivacyPolicyPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeInTheDocument();
    expect(container.textContent).toContain('Supabase');
    expect(container.textContent).toContain('OpenFreeMap');
    expect(container.textContent).toContain('Zero third-party ad, tracking, or crash-reporting SDKs');
    expect(container.textContent).toContain('Support channel pending configuration');
    expect(container.textContent).not.toContain('service_role');
    expect(container.textContent).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(container.textContent).not.toContain('support@rhyvia.app');
    expect(screen.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms');
    expect(screen.getByRole('link', { name: 'Account Deletion Instructions' })).toHaveAttribute(
      'href',
      '/account/delete'
    );
  });

  it('renders /terms with cautious pre-release legal notice, IP/trademark rules, and moderation scope', () => {
    const { container } = render(<TermsOfServicePage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Terms of Service' })).toBeInTheDocument();
    expect(container.textContent).toContain('Third-Party Trademarks');
    expect(container.textContent).toContain('restricted to administrators');
    expect(container.textContent).toContain('pending legal review');
    expect(container.textContent).not.toContain('support@rhyvia.app');
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
  });

  it('renders configured support destinations when valid env values are supplied', () => {
    const configured = resolveSupportContact({
      NEXT_PUBLIC_SUPPORT_URL: 'https://help.rhyvia.org/contact',
      NEXT_PUBLIC_SUPPORT_EMAIL: 'helpdesk@rhyvia.org',
    });
    render(<SupportContactBlock contact={configured} />);
    expect(screen.getByRole('link', { name: 'https://help.rhyvia.org/contact' })).toHaveAttribute(
      'href',
      'https://help.rhyvia.org/contact'
    );
    expect(screen.getByRole('link', { name: 'helpdesk@rhyvia.org' })).toHaveAttribute(
      'href',
      'mailto:helpdesk@rhyvia.org'
    );
  });

  it('exposes /privacy, /terms, /account/delete, Support, and Source Code links in Footer and Delete page', () => {
    render(<Footer />);
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms');
    expect(screen.getByRole('link', { name: 'Delete Account' })).toHaveAttribute('href', '/account/delete');
    expect(screen.getByRole('link', { name: 'Support' })).toHaveAttribute('href', '/privacy#support');
    expect(screen.getByRole('link', { name: 'Source Code' })).toHaveAttribute('href', PUBLIC_SOURCE_REPO_URL);

    render(<AccountDeleteInfoPage />);
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy');
    expect(screen.getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms');
  });
});
