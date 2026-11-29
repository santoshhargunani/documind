import { HttpErrorResponse } from '@angular/common/http';
import { Component, OnInit, inject, isDevMode, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { ApiService, AskResponse, DocumentUploadResponse } from './api.service';

type HealthStatus = 'checking' | 'online' | 'offline';
type PlaygroundScreen = 'ask' | 'upload';

@Component({
  imports: [FormsModule],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App implements OnInit {
  private readonly api = inject(ApiService);

  protected readonly isLocalDevelopment = isDevMode();
  protected readonly activeScreen = signal<PlaygroundScreen>('ask');
  protected readonly token = signal('');
  protected readonly tenantId = signal('acme');
  protected readonly tokenMessage = signal('');
  protected readonly tokenError = signal(false);
  protected readonly isGeneratingToken = signal(false);
  protected readonly question = signal('');
  protected readonly answer = signal<AskResponse | null>(null);
  protected readonly errorMessage = signal('');
  protected readonly healthStatus = signal<HealthStatus>('checking');
  protected readonly isAsking = signal(false);
  protected readonly selectedFile = signal<File | null>(null);
  protected readonly uploadResult = signal<DocumentUploadResponse | null>(null);
  protected readonly uploadMessage = signal('');
  protected readonly uploadError = signal(false);
  protected readonly isUploading = signal(false);

  ngOnInit(): void {
    this.checkHealth();
  }

  protected checkHealth(): void {
    this.healthStatus.set('checking');
    this.api
      .checkHealth()
      .subscribe({
        next: () => this.healthStatus.set('online'),
        error: () => this.healthStatus.set('offline'),
      });
  }

  protected submitQuestion(): void {
    const question = this.question().trim();
    const token = this.token().trim();
    if (!question || !token || this.isAsking()) {
      return;
    }

    this.errorMessage.set('');
    this.answer.set(null);
    this.isAsking.set(true);

    this.api
      .ask(question, token)
      .pipe(finalize(() => this.isAsking.set(false)))
      .subscribe({
        next: (result) => this.answer.set(result),
        error: (error: unknown) => this.errorMessage.set(this.describeError(error)),
      });
  }

  protected generateDevToken(): void {
    const tenantId = this.tenantId().trim();
    if (!tenantId || this.isGeneratingToken()) {
      return;
    }

    this.tokenMessage.set('');
    this.tokenError.set(false);
    this.isGeneratingToken.set(true);

    this.api
      .createDevToken(tenantId)
      .pipe(finalize(() => this.isGeneratingToken.set(false)))
      .subscribe({
        next: (result) => {
          this.token.set(result.access_token);
          this.tokenError.set(false);
          this.tokenMessage.set(
            `Local token for ${result.tenant_id} created. It expires in ${Math.round(result.expires_in / 60)} minutes.`,
          );
        },
        error: (error: unknown) => {
          this.tokenError.set(true);
          this.tokenMessage.set(this.describeTokenError(error));
        },
      });
  }

  protected selectFile(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }

    this.selectedFile.set(target.files?.[0] ?? null);
    this.uploadResult.set(null);
    this.uploadMessage.set('');
    this.uploadError.set(false);
  }

  protected uploadDocument(): void {
    const file = this.selectedFile();
    const token = this.token().trim();
    if (!file || !token || this.isUploading()) {
      return;
    }
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      this.uploadError.set(true);
      this.uploadMessage.set('Choose a PDF file to upload.');
      return;
    }

    this.uploadMessage.set('');
    this.uploadResult.set(null);
    this.uploadError.set(false);
    this.isUploading.set(true);

    this.api
      .uploadDocument(file, token)
      .pipe(finalize(() => this.isUploading.set(false)))
      .subscribe({
        next: (result) => {
          this.uploadResult.set(result);
          this.uploadMessage.set(
            `${result.filename} uploaded successfully. Document processing will start automatically.`,
          );
        },
        error: (error: unknown) => {
          this.uploadError.set(true);
          this.uploadMessage.set(this.describeUploadError(error));
        },
      });
  }

  private describeError(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      const detail = error.error?.detail;
      if (typeof detail === 'string') {
        return detail;
      }
      if (error.status === 0) {
        return 'Could not reach the API. Check that the API service is available.';
      }
      return `The API request failed (${error.status}). Check the token and try again.`;
    }
    return 'An unexpected error occurred while calling the API.';
  }

  private describeUploadError(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 0) {
        return 'The upload status could not be confirmed. Check the bucket before retrying.';
      }
      if (error.status === 401) {
        return 'The access token is missing, invalid, or expired.';
      }
      if (error.status === 413) {
        return 'The PDF is larger than the configured upload limit.';
      }
      const detail = error.error?.detail;
      if (typeof detail === 'string') {
        return detail;
      }
      return `The upload failed (HTTP ${error.status}).`;
    }
    return 'An unexpected error occurred while uploading the document.';
  }

  private describeTokenError(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 404) {
        return 'Local token helper is disabled. Start FastAPI with DOCUMIND_ENABLE_DEV_TOKEN_ENDPOINT=true.';
      }
      if (error.status === 0) {
        return 'Could not reach FastAPI. Check that the local API is running.';
      }
      const detail = error.error?.detail;
      if (typeof detail === 'string') {
        return detail;
      }
      return `Could not create a token (HTTP ${error.status}).`;
    }
    return 'An unexpected error occurred while creating the token.';
  }
}
