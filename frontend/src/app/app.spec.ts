import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from './app';
import { ApiService } from './api.service';

describe('App', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('checks API health and renders the playground', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    http.expectOne('/api/health').flush({ status: 'ok' });
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('h1')?.textContent).toContain(
      'knowledge base.',
    );
    expect(fixture.nativeElement.textContent).toContain('API connected');
  });

  it('sends questions with a bearer token', () => {
    const api = TestBed.inject(ApiService);
    api.ask('What does the document say?', 'test-jwt').subscribe();

    const request = http.expectOne('/api/ask');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ question: 'What does the document say?' });
    expect(request.request.headers.get('Authorization')).toBe('Bearer test-jwt');
    request.flush({ answer: 'The document says hello.', is_grounded: true });
  });

  it('requests a local playground token for the selected tenant', () => {
    const api = TestBed.inject(ApiService);
    api.createDevToken('acme').subscribe();

    const request = http.expectOne('/api/dev/token');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ tenant_id: 'acme' });
    request.flush({
      access_token: 'test-jwt',
      token_type: 'bearer',
      expires_in: 3600,
      tenant_id: 'acme',
    });
  });

  it('uploads a PDF with the bearer token and filename', () => {
    const api = TestBed.inject(ApiService);
    const file = new File(['%PDF-1.7'], 'strategies.pdf', { type: 'application/pdf' });
    api.uploadDocument(file, 'test-jwt').subscribe();

    const request = http.expectOne(
      (candidate) =>
        candidate.url === '/api/documents/upload' &&
        candidate.params.get('filename') === 'strategies.pdf',
    );
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toBe(file);
    expect(request.request.headers.get('Authorization')).toBe('Bearer test-jwt');
    request.flush({
      status: 'uploaded',
      filename: 'strategies.pdf',
      tenant_id: 'acme',
      gcs_uri: 'gs://raw-docs/acme/123/strategies.pdf',
      size_bytes: 8,
    });
  });

  it('opens the document upload screen', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });

    const uploadTab = Array.from(
      fixture.nativeElement.querySelectorAll('[role="tab"]') as NodeListOf<HTMLButtonElement>,
    ).find((button) => button.textContent?.includes('Upload PDF'));
    uploadTab?.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('#upload-title')?.textContent).toContain(
      'Upload a PDF',
    );
  });
});
