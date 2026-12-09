package org.modernash.renovatio.api.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.modernash.renovatio.api.entity.ProjectEntity;
import org.modernash.renovatio.api.repository.ProjectRepository;
import org.modernash.renovatio.api.service.ArchitecturePreviewService;
import org.modernash.renovatio.api.service.WorkbenchSourceExplorerService;
import org.modernash.renovatio.profile.MigrationProfiles;
import org.modernash.renovatio.provider.cobol.service.JavaGenerationService;
import org.modernash.renovatio.shared.domain.Workspace;
import org.modernash.renovatio.shared.nql.NqlQuery;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.SpyBean;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@SpringBootTest(properties = {
        "spring.datasource.hikari.maximum-pool-size=1",
        "spring.datasource.hikari.connection-timeout=1500",
        "renovatio.workbench.dev-no-auth-enabled=true"})
@AutoConfigureMockMvc
@ActiveProfiles("test")
class WorkbenchSingleConnectionPoolReleaseTest {
    @Autowired MockMvc mvc;
    @Autowired ProjectRepository projects;
    @Autowired ArchitecturePreviewService previews;
    @SpyBean WorkbenchSourceExplorerService sourceExplorer;
    @SpyBean JavaGenerationService generation;
    @TempDir Path workspace;

    @Test
    void filesystemWorkDoesNotHoldTheOnlyDatabaseConnection() throws Exception {
        String projectId = projects.save(ProjectEntity.builder()
                .name("Pool release")
                .workspacePath(workspace.toString())
                .build()).getId();
        CountDownLatch scanStarted = new CountDownLatch(1);
        CountDownLatch finishScan = new CountDownLatch(1);
        doAnswer(invocation -> {
            Object result = invocation.callRealMethod(); // completes the repository lookup first
            scanStarted.countDown();
            assertThat(finishScan.await(5, TimeUnit.SECONDS)).isTrue();
            return result;
        }).when(sourceExplorer).summary(anyString());

        try (var executor = Executors.newSingleThreadExecutor()) {
            var first = executor.submit(() -> mvc.perform(get(
                    "/api/projects/{id}/workbench/source-explorer", projectId)).andReturn());
            assertThat(scanStarted.await(5, TimeUnit.SECONDS)).isTrue();
            try {
                var second = mvc.perform(get(
                        "/api/projects/{id}/workbench/context", projectId)).andReturn();
                assertThat(second.getResponse().getStatus()).isEqualTo(200);
            } finally {
                finishScan.countDown();
            }
            assertThat(first.get(5, TimeUnit.SECONDS).getResponse().getStatus()).isEqualTo(200);
        }
    }

    @Test
    void architectureGenerationRunsOutsideTheDatabaseTransaction() throws Exception {
        Files.writeString(workspace.resolve("preview.cob"), """
                IDENTIFICATION DIVISION.
                PROGRAM-ID. PREVIEW.
                DATA DIVISION.
                WORKING-STORAGE SECTION.
                01 CUSTOMER-NAME PIC X(20).
                PROCEDURE DIVISION.
                MAIN-PARA.
                    MOVE 'A' TO CUSTOMER-NAME.
                """);
        String projectId = projects.save(ProjectEntity.builder()
                .name("Preview pool release")
                .workspacePath(workspace.toString())
                .build()).getId();
        doAnswer(invocation -> {
            assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
            return invocation.callRealMethod();
        }).when(generation).previewArchitecture(any(NqlQuery.class), any(Workspace.class),
                any(MigrationProfiles.EffectiveProfile.class));
        assertThat(previews.preview(projectId, null, null)).isNotNull();
    }
}
