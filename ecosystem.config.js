module.exports = {
  apps : [{
    name: "matatu-api",
    script: "dist/server.js",  // Matches your package.json "start" script
    instances: 1,              // Run 1 instance (See note below about WebSockets*)
    exec_mode: "fork",
    autorestart: true,
    watch: false,              // Don't watch files in production (saves CPU)
    max_memory_restart: '4G',  // Restart if app uses >4GB RAM (Safety net)
    env_file: ".env",          // Force PM2 to read your .env file
    env: {
      NODE_ENV: "production"
    }
  }]
};