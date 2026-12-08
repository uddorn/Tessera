import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';

@Injectable()
export class ProjectEvents {
  private readonly updates = new Subject<string>();
  readonly changes = this.updates.asObservable();

  async afterCommit<T>(projectId: string, operation: Promise<T>): Promise<T> {
    const result = await operation;
    this.updates.next(projectId);
    return result;
  }
}
