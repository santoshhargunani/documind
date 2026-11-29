import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

export interface HealthResponse {
  status: string;
}

export interface AskResponse {
  answer: string;
  is_grounded: boolean | null;
}

export interface DevTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  tenant_id: string;
}

export interface DocumentUploadResponse {
  status: string;
  filename: string;
  tenant_id: string;
  gcs_uri: string;
  size_bytes: number;
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = '/api';

  checkHealth(): Observable<HealthResponse> {
    return this.http.get<HealthResponse>(`${this.apiUrl}/health`);
  }

  createDevToken(tenantId: string): Observable<DevTokenResponse> {
    return this.http.post<DevTokenResponse>(`${this.apiUrl}/dev/token`, {
      tenant_id: tenantId,
    });
  }

  uploadDocument(file: File, token: string): Observable<DocumentUploadResponse> {
    return this.http.post<DocumentUploadResponse>(
      `${this.apiUrl}/documents/upload`,
      file,
      {
        params: { filename: file.name },
        headers: new HttpHeaders({ Authorization: `Bearer ${token}` }),
      },
    );
  }

  ask(question: string, token: string): Observable<AskResponse> {
    return this.http.post<AskResponse>(
      `${this.apiUrl}/ask`,
      { question },
      {
        headers: new HttpHeaders({ Authorization: `Bearer ${token}` }),
      },
    );
  }
}
