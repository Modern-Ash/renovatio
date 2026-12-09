package org.modernash.renovatio.api.controller;

import java.sql.SQLException;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.TransactionException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import jakarta.persistence.PersistenceException;

/** A lock held by another SQLite process is temporary and safe to retry after release. */
@RestControllerAdvice
public class SQLiteBusyExceptionHandler {
    public record Problem(String code, String message) { }

    @ExceptionHandler({DataAccessException.class, TransactionException.class, PersistenceException.class})
    ResponseEntity<Problem> databaseFailure(RuntimeException exception) {
        if (isSQLiteBusy(exception)) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE)
                    .header("Retry-After", "2")
                    .body(new Problem("SQLITE_BUSY", "The project database is temporarily busy. Retry after the other process releases it."));
        }
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .body(new Problem("DATABASE_ERROR", "The project database is unavailable."));
    }

    private boolean isSQLiteBusy(Throwable exception) {
        for (Throwable cause = exception; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLException sql && (sql.getErrorCode() == 5 || sql.getErrorCode() == 6)) return true;
        }
        return false;
    }
}
