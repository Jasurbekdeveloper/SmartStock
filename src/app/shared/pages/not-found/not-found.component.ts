import { Component } from '@angular/core';
import { RouterModule } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '../../../core/pipes/translate.pipe';

/** A link that leads nowhere: say so instead of silently landing on the dashboard. */
@Component({
  selector: 'app-not-found',
  standalone: true,
  imports: [RouterModule, MatButtonModule, MatIconModule, TranslatePipe],
  template: `
    <div class="empty-state min-h-[60vh]">
      <mat-icon>travel_explore</mat-icon>
      <p class="text-5xl font-extrabold money">404</p>
      <p class="empty-state__title">{{ 'notFound.title' | translate }}</p>
      <p class="text-sm max-w-sm">{{ 'notFound.hint' | translate }}</p>
      <a mat-flat-button color="primary" class="mt-4" routerLink="/dashboard"><mat-icon>home</mat-icon>{{ 'notFound.home' | translate }}</a>
    </div>
  `
})
export class NotFoundComponent {}
