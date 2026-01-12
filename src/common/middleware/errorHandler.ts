// middleware/errorHandler.ts
import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';

// Custom error class for operational errors
export class AppError extends Error {
  statusCode: number;
  isOperational: boolean;

  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

// Handle MongoDB cast errors
const handleCastErrorDB = (err: mongoose.Error.CastError) => {
  const message = `Invalid ${err.path}: ${err.value}`;
  return new AppError(message, 400);
};

// Handle MongoDB duplicate key errors
const handleDuplicateFieldsDB = (err: any) => {
  const value = err.errmsg?.match(/(["'])(\\?.)*?\1/)?.[0];
  const message = `Duplicate field value: ${value}. Please use another value!`;
  return new AppError(message, 400);
};

// Handle MongoDB validation errors
const handleValidationErrorDB = (err: mongoose.Error.ValidationError) => {
  const errors = Object.values(err.errors).map((el: any) => el.message);
  const message = `Invalid input data. ${errors.join('. ')}`;
  return new AppError(message, 400);
};

// Handle JWT errors
const handleJWTError = () =>
  new AppError('Invalid token. Please log in again!', 401);

const handleJWTExpiredError = () =>
  new AppError('Your token has expired! Please log in again.', 401);

// Send error response in development
const sendErrorDev = (err: any, res: Response) => {
  // In development, send full error details
  const statusCode = err.statusCode || 500;
  
  res.status(statusCode).json({
    status: err.status || 'error',
    error: err,
    message: err.message,
    stack: err.stack,
  });
};

// Send error response in production
const sendErrorProd = (err: any, res: Response) => {
  // Operational, trusted error: send message to client
  if (err.isOperational) {
    res.status(err.statusCode).json({
      status: err.status,
      message: err.message,
    });
  } else if (err instanceof Error && err.message) {
    // Regular Error objects with messages - send as 500 with the message
    res.status(500).json({
      status: 'error',
      message: err.message,
    });
  } else {
    // Unknown error: don't leak error details
    res.status(500).json({
      status: 'error',
      message: 'Something went wrong!',
    });
  }
};

// Global error handling middleware
export const globalErrorHandler = (
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) => {
  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  // Check if headers were already sent
  if (res.headersSent) {
    return next(err);
  }

  if (process.env.NODE_ENV === 'development') {
    sendErrorDev(err, res);
  } else if (process.env.NODE_ENV === 'production') {
    let error = { ...err };
    error.message = err.message;

    // Handle specific error types
    if (err.name === 'CastError') error = handleCastErrorDB(err);
    if (err.code === 11000) error = handleDuplicateFieldsDB(err);
    if (err.name === 'ValidationError') error = handleValidationErrorDB(err);
    if (err.name === 'JsonWebTokenError') error = handleJWTError();
    if (err.name === 'TokenExpiredError') error = handleJWTExpiredError();

    sendErrorProd(error, res);
  } else {
    // Default to production-style errors if NODE_ENV not set
    sendErrorProd(err, res);
  }
};

// Async error wrapper to catch errors in async route handlers
export const catchAsync = (fn: Function) => {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
};

// Handle uncaught exceptions - log but keep server running
export const handleUncaughtException = () => {
  process.on('uncaughtException', (err: Error) => {
    console.log('Stack trace:', err.stack);
    // Don't exit - just log the error
  });
};

// Handle unhandled promise rejections - log but keep server running
export const handleUnhandledRejection = () => {
  process.on('unhandledRejection', (err: Error) => {
    console.log('Stack trace:', err.stack);
    // Don't exit or close server - just log the error
  });
};

// Handle SIGTERM - graceful shutdown only (no forced exit)
export const handleSigterm = (server: any) => {
//   process.on('SIGTERM', () => {
//     console.log('👋 SIGTERM RECEIVED. Attempting graceful shutdown...');
//     server.close(() => {
//       console.log('✅ Server closed gracefully');
//     });
//     // Don't call process.exit() - let the process manager handle it
//   });
};

// 404 handler middleware
export const notFoundHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const err = new AppError(
    `Can't find ${req.originalUrl} on this server!`,
    404
  );
  next(err);
};

// Helper functions for common error scenarios
export const throwNotFound = (message: string = 'Resource not found') => {
  throw new AppError(message, 404);
};

export const throwBadRequest = (message: string = 'Bad request') => {
  throw new AppError(message, 400);
};

export const throwUnauthorized = (message: string = 'Unauthorized') => {
  throw new AppError(message, 401);
};

export const throwForbidden = (message: string = 'Forbidden') => {
  throw new AppError(message, 403);
};

export const throwConflict = (message: string = 'Conflict') => {
  throw new AppError(message, 409);
};