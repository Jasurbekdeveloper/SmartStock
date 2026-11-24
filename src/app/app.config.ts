import { ApplicationConfig, isDevMode } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideHttpClient, withFetch } from '@angular/common/http';
import { DateAdapter, provideNativeDateAdapter } from '@angular/material/core';
import { DotDateAdapter } from './core/i18n/date-adapter';
import { MatPaginatorIntl } from '@angular/material/paginator';
import { TranslatedPaginatorIntl } from './core/i18n/paginator-intl';

import { provideTranslateService } from '@ngx-translate/core';
import { provideTranslateHttpLoader } from '@ngx-translate/http-loader';

import { routes } from './app.routes';
import { provideFirebase } from './core/firebase/firebase.providers';
import { provideServiceWorker } from '@angular/service-worker';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(routes, withComponentInputBinding()),

    // 1. NG02801 xatosini yopish uchun withFetch() qo'shildi
    provideHttpClient(withFetch()),

    // No animations provider: @angular/animations has no Angular 21-compatible
    // release yet (jumps 20.x -> 22.x), and importing it (even the no-op
    // variant) pulls in that missing package. Angular Material still works
    // fully without one — component animation triggers just no-op instead of
    // transitioning, which is an acceptable tradeoff here.

    provideFirebase(),

    // mat-datepicker's date formatting/parsing (Products, Sales History filters).
    provideNativeDateAdapter(),
    // …shown and typed as dd.mm.yyyy, not the US mm/dd/yyyy.
    { provide: DateAdapter, useClass: DotDateAdapter },

    { provide: MatPaginatorIntl, useClass: TranslatedPaginatorIntl },

    provideTranslateService({
      fallbackLang: 'en', 
      loader: provideTranslateHttpLoader({
        prefix: 'assets/i18n/',
        suffix: '.json'
      })
    }), provideServiceWorker('ngsw-worker.js', {
            enabled: !isDevMode(),
            registrationStrategy: 'registerWhenStable:30000'
          })
  ]
};
