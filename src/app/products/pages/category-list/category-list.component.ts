import { RouterModule } from '@angular/router';
import { ProductService } from '../../../core/services/product.service';
import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslateModule } from '@ngx-translate/core';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatInputModule } from '@angular/material/input';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatPaginatorModule } from '@angular/material/paginator';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { TranslatePipe } from '../../../core/pipes/translate.pipe';
import { Category, CategoryService } from '../../../core/services/category.service';
import { parseAxisValues } from '../../../core/utils/product-variants';
import { StorageService } from '../../../core/services/storage.service';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { createPagination } from '../../../core/utils/pagination';
import { imageUploadErrorKey } from '../../../core/utils/image-compress';

@Component({
  selector: 'app-category-list',
  standalone: true,
  imports: [RouterModule,
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    TranslateModule,
    TranslatePipe,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatCardModule,
    MatIconModule,
    MatTooltipModule,
    MatPaginatorModule,
    MatProgressSpinnerModule,
    MatSlideToggleModule
  ],
  templateUrl: './category-list.component.html',
  styleUrl: './category-list.component.css'
})
export class CategoryListComponent {
  private categoryService = inject(CategoryService);
  private storageService = inject(StorageService);
  private fb = inject(FormBuilder);
  private dialog = inject(MatDialog);

  categories = toSignal(this.categoryService.getCategories(), { initialValue: [] });
  private products = toSignal(inject(ProductService).getProducts(), { initialValue: [] });
  /** Products per category, shown in the list (and linking to them). */
  productCount = computed(() => {
    const counts = new Map<string, number>();
    for (const p of this.products()) counts.set(p.categoryId, (counts.get(p.categoryId) ?? 0) + 1);
    return counts;
  });
  pagination = createPagination(this.categories);

  showCreateForm = signal(false);
  submitting = signal(false);
  errorKey = signal<string | null>(null);

  editingId = signal<string | null>(null);
  editName = signal('');
  editImageUrl = signal('');
  /** Default variant characteristics, typed as "Hajm, Quvvat". */
  editAttributes = signal('');
  editImageUploading = signal(false);
  savingEdit = signal(false);

  createImagePreviewUrl = signal('');
  createImageUploading = signal(false);

  createForm = this.fb.nonNullable.group({
    name: ['', Validators.required],
    imageUrl: [''],
    variantAttributes: [''],
    trackExpiry: [false]
  });

  openCreateForm() {
    this.createForm.reset({ name: '', imageUrl: '', variantAttributes: '', trackExpiry: false });
    this.createImagePreviewUrl.set('');
    this.errorKey.set(null);
    this.showCreateForm.set(true);
  }

  cancelCreate() {
    this.showCreateForm.set(false);
  }

  onCreateFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    this.createImageUploading.set(true);
    this.storageService.uploadCategoryImage(file).subscribe({
      next: (url) => {
        this.createForm.patchValue({ imageUrl: url });
        this.createImagePreviewUrl.set(url);
        this.createImageUploading.set(false);
      },
      error: (err) => {
        console.error('Category image upload error:', err);
        this.errorKey.set(imageUploadErrorKey(err));
        this.createImageUploading.set(false);
      }
    });
  }

  onEditFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    this.editImageUploading.set(true);
    this.storageService.uploadCategoryImage(file).subscribe({
      next: (url) => {
        this.editImageUrl.set(url);
        this.editImageUploading.set(false);
      },
      error: (err) => {
        console.error('Category image upload error:', err);
        this.errorKey.set(imageUploadErrorKey(err));
        this.editImageUploading.set(false);
      }
    });
  }

  submitCreate() {
    if (this.createForm.invalid) {
      this.createForm.markAllAsTouched();
      return;
    }

    this.submitting.set(true);
    this.errorKey.set(null);
    const { name, imageUrl, variantAttributes, trackExpiry } = this.createForm.getRawValue();

    this.categoryService.addCategory({ name, imageUrl: imageUrl.trim() || undefined, variantAttributes: parseAxisValues(variantAttributes), trackExpiry }).subscribe({
      next: () => {
        this.submitting.set(false);
        this.showCreateForm.set(false);
      },
      error: (err) => {
        console.error('Create category error:', err);
        this.errorKey.set('messages.error');
        this.submitting.set(false);
      }
    });
  }

  toggleTrackExpiry(category: Category, value: boolean) {
    this.categoryService.setTrackExpiry(category.id, value).subscribe({
      error: (err) => {
        console.error('Update category error:', err);
        this.errorKey.set('messages.error');
      }
    });
  }

  startEdit(category: Category) {
    this.editingId.set(category.id);
    this.editName.set(category.name);
    this.editImageUrl.set(category.imageUrl ?? '');
    this.editAttributes.set(category.variantAttributes?.join(', ') ?? '');
    this.errorKey.set(null);
  }

  cancelEdit() {
    this.editingId.set(null);
  }

  saveEdit(id: string) {
    const name = this.editName().trim();
    if (!name) return;

    this.savingEdit.set(true);
    this.errorKey.set(null);

    this.categoryService.updateCategory(id, {
      name,
      imageUrl: this.editImageUrl().trim() || undefined,
      variantAttributes: parseAxisValues(this.editAttributes())
    }).subscribe({
      next: () => {
        this.savingEdit.set(false);
        this.editingId.set(null);
      },
      error: (err) => {
        console.error('Update category error:', err);
        this.errorKey.set('messages.error');
        this.savingEdit.set(false);
      }
    });
  }

  requestDelete(category: Category) {
    this.dialog
      .open(ConfirmDialogComponent, {
        data: { titleKey: 'buttons.delete', messageKey: 'categories.confirmDelete' }
      })
      .afterClosed()
      .subscribe((confirmed) => {
        if (!confirmed) return;

        this.categoryService.deleteCategory(category.id).subscribe({
          error: (err) => {
            console.error('Delete category error:', err);
            this.errorKey.set('messages.error');
          }
        });
      });
  }
}
